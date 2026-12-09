# Other major sections: brief recipes + safety

Base `B=http://127.0.0.1:3001/api`. Legend: **[SAFE]** reversible config/content, no cost |
**[COST]** spawns an agent / spends money - document, do not fire in tests |
**[LIVE]** touches an external service (Telegram/Google/etc.) | **[READ]** read-only.

## Workspaces (Mission Control)  [SAFE create; COST to run threads]

Creating a workspace just registers a directory - no agent runs. Verified.
```bash
curl -s -X POST $B/workspaces -H 'content-type: application/json' \
  -d '{"name":"my-ws","directory":"C:\\path\\to\\repo"}'   # -> {id,...}
curl -s $B/workspaces                                       # list
curl -s -X DELETE $B/workspaces/<id>                        # remove registration (dir untouched)
```
**Threads** (delegated coding tasks): `POST $B/workspaces/<id>/threads {prompt, mode:"local"|"worktree", planFirst?}`
creates a thread. **[COST] The agent starts when you `POST .../threads/<tid>/approve`** (or on a
`planFirst` plan). Read: `GET .../threads`, `GET .../threads/<tid>` (+ `/diff`). Stop/undo:
`POST .../threads/<tid>/stop`, `DELETE .../threads/<tid>`. NEVER call `/approve`, `/steer`,
`/continue`, `/merge`, `/request-changes` in a test - they spend money.

## Lessons (courses > modules > lessons > blocks)  [SAFE CRUD; COST only if you drive the agent]

Per-workspace LMS content under `<workspace.directory>/.exsecai/lessons/`. All CRUD is
deterministic REST - you do NOT need an agent to author or edit a lesson. `LB=$B/workspaces/<id>/lessons`.

**CRITICAL - the dashboard Lessons page renders ONLY these `.exsecai/lessons/{courses,lessons}/*.json`
blocks.** To create or modify what a user sees on the Lessons surface, edit that JSON (via the REST
above, or the lesson's `blocks` array in `<ws>/.exsecai/lessons/lessons/<lid>.json`). Do NOT edit HTML
lessons (e.g. a teach-pro `LESSONS/*.html` file that may sit in the same workspace) - those are a
SEPARATE offline artifact the Lessons page does not read, and there is NO HTML->JSON importer, so
edits there will never appear on the page. A free-form workspace-agent chat that is not grounded at
the JSON file will often edit the HTML by mistake; ground it at the `.exsecai/lessons/lessons/<lid>.json`
path (the Lessons dock now auto-grounds the first message of a session).

Authoring flow (each step returns the id for the next):
```bash
curl -s -X POST $LB/courses -H 'content-type: application/json' -d '{"title":"Options Income"}'          # -> {id:cid,...}
curl -s -X POST $LB/courses/<cid>/modules -H 'content-type: application/json' -d '{"title":"Income"}'     # -> {id:mid,...}
curl -s -X POST $LB/courses/<cid>/modules/<mid>/lessons -H 'content-type: application/json' \
  -d '{"title":"Cash-Secured Puts","eyebrow":"Lesson 3.2","meta":["12 min read","Intermediate"]}'         # -> {id:lid,status,...}
curl -s -X POST $LB/lessons/<lid>/blocks -H 'content-type: application/json' \
  -d '{"block":{"kind":"paragraph","text":"A cash-secured put..."}}'                                      # repeat per block ("index":n to insert)
curl -s "$LB/lessons/<lid>"           # READ full lesson -- NOTE the DOUBLE path: /lessons/lessons/<lid>
curl -s "$LB/courses/<cid>/lessons"   # rail summaries {id,title,status,eyebrow} per lesson
curl -s -X POST $LB/courses/<cid>/lessons/<lid>/progress -H 'content-type: application/json' -d '{"status":"done"}'  # locked|in_progress|done
```
Edit / reorder / delete a block; repair a corrupt lesson:
```bash
curl -s -X PATCH $LB/lessons/<lid>/blocks/<bid> -H 'content-type: application/json' -d '{"patch":{"text":"new text"}}'  # change fields in place
curl -s -X PATCH $LB/lessons/<lid>/blocks/<bid> -H 'content-type: application/json' -d '{"index":0}'                    # move to position
curl -s -X DELETE $LB/lessons/<lid>/blocks/<bid>
curl -s -X PUT $LB/lessons/<lid>/restore -H 'content-type: application/json' -d '{"lesson":{ ...full lesson... }}'      # corrupt-safe full rewrite from a snapshot
```
Progression: first lesson in a course = `in_progress`, rest `locked`; completing one auto-unlocks
the next in module order; completing a `locked` lesson -> 409. Invalid block -> 422 + reason
(server validates every write). GET on a corrupt lesson file -> 500 (fail-fast); use `restore`.

Block kinds (source of truth `scripts/dashboard/server/lib/lesson-blocks.js`; `?` = optional):
- `paragraph|heading|callout` `{text}` (heading `level?` 2|3; callout `label?`)
- `list` `{items:[string], ordered?}` | `keyterms` `{terms:[{term,def}]}`
- `image` `{src?,alt?,caption?}` | `video` `{src?,title?,duration?}`
- `quiz` `{question, options:[{text,correct?}] (>=2), multi?}` | `flashcard` `{front,back}`
- `widget` `{html, css?,js?,title?,trust?}` (sandboxed) | `embed` `{url? and/or html,css?,js?, title?,subtitle?,trust?}` (>=1 of url|html)

Interactive/animated/3D/game content (three.js, drag-drop, kids animation, custom quiz/flashcard UI,
calculators, video/YouTube) uses `widget`/`embed` -- and `/generate` CANNOT emit those (it refuses
widget/embed), so POST them directly. Trust model + a browser-verified, ready-to-POST template gallery
(planet, solar system, kids counter, drag-drop, sim chart, flashcard deck, feedback quiz, trusted
state/file widgets, YouTube) + an age-group design guide: **`references/lesson-interactive.md`**
(templates in `.pi/skills/exsecai-operate/templates/lessons/`).

### Generate blocks with AI in one call (SSE)  [COST - spends tokens]
`POST $LB/lessons/<lid>/generate {prompt}` -> Server-Sent Events: `event: block` per validated,
persisted block, then `event: done {added,rejected}` (`event: error` on failure). Each block is
appended (existing blocks untouched); uses the workspace's Agent-tab backend/model; `501` if
generation is not wired. This is the path behind the Lessons UI "Generate" box -- PREFER it for
"add a quiz on X" / "draft this lesson" over the raw agent WS below, since it validates + persists
for you. Read the stream with a tiny node client (fetch + response.body reader), same as the UI's
`streamGenerateBlocks`.

### Drive the agent to edit/generate a lesson  [COST - spends tokens]
Only for CONVERSATIONAL edits ("rewrite this block friendlier") when `/generate` and the REST
above don't fit. For deterministic edits use the REST above (free, no agent); for AI authoring
prefer `/generate`. The agent edits the lesson JSON file directly; afterwards re-GET the lesson to
see the change.

Two WebSocket channels (WS, not curl - use a tiny node client):
- **Workspace agent** `ws://127.0.0.1:3001/ws/workspace-agent?ws=<id>` - cwd = the workspace
  dir, so use the RELATIVE path `.exsecai/lessons/lessons/<lid>.json`. Flow: send
  `{type:"subscribe"}` -> `{type:"set_backend",backend:"claude-code"}` -> `{type:"prompt",text:<contract>}`; await a `turn_end` event.
- **Global chat** `ws://127.0.0.1:3001/ws/chat` - cwd = PROJECT_ROOT, so use the ABSOLUTE
  path `<workspace.directory>/.exsecai/lessons/lessons/<lid>.json`. Send `{type:"prompt",text:<contract>}`. (This is what the Lessons UI uses via `openChatPanel`.)

Edit CONTRACT (mirror what the UI sends): name the file + the target block id, then:
*"find the block with id \"<bid>\" in its `blocks` array and change its fields in place. Keep
every existing block (do NOT delete or reorder them) and preserve each existing block id;
append a new block only if asked; keep the file valid JSON."* After the turn, re-GET the
lesson and confirm every EXISTING block id is still present in the same relative order (new
appended blocks are fine). The safety invariant (enforced by `validateLessonEdit`, which the
UI auto-reverts on): no existing block deleted or reordered -- appends are allowed.

Minimal node WS client (drive the workspace agent):
```js
import WebSocket from 'ws';
const ws = new WebSocket('ws://127.0.0.1:3001/ws/workspace-agent?ws=<id>');
ws.on('open', () => ws.send(JSON.stringify({ type: 'subscribe' })));
ws.on('message', (r) => { const m = JSON.parse(r);
  if (m.type === 'agent_history') {                       // first snapshot -> pick backend, then prompt
    ws.send(JSON.stringify({ type: 'set_backend', backend: 'claude-code' }));
    setTimeout(() => ws.send(JSON.stringify({ type: 'prompt', text: CONTRACT })), 500);
  }
  if (m.type === 'turn_end') ws.close();                  // then: curl GET the lesson to confirm the edit
});
```

## Projects -- MOVED to `sections/projects.md`

Was listed here as `[SAFE]`, which is wrong in two ways that matter:
`DELETE /api/projects/<name>` is a `!!`, and `/pause`, `/resume` and `/run` are
BULK writes that silently skip every `type: prompt` task while reporting success.

```bash
curl -s -X POST $B/projects -H 'content-type: application/json' -d '{"name":"my-project"}'
curl -s -X DELETE $B/projects/my-project          # only if it has no tasks
```

## Prompts -- MOVED to `sections/prompts.md`

Was listed here as `[SAFE]`. `DELETE /api/prompts/<id>` is `fs.unlinkSync` with
no trash and no restore -- the strictest `!!` outside captures.

```bash
curl -s -X POST $B/prompts -H 'content-type: application/json' \
  -d '{"title":"my-prompt","text":"Hello {{name}}","folder":"General","tags":["x"]}'   # -> {id,...}
curl -s -X DELETE $B/prompts/<id>                 # PERMANENT
```

## Files (project file tree)  [SAFE]  (verified)
```bash
curl -s -X POST $B/files/create -H 'content-type: application/json' \
  -d '{"path":"scratch/note.txt","type":"file","content":"hi"}'   # path is relative to project root
curl -s "$B/files/content?path=scratch/note.txt"                  # READ (note: /files/content, not /files)
curl -s -X DELETE "$B/files?path=scratch/note.txt"                # delete (this one is /files)
```

<!-- REMOVED 2026-08-20: the Commitments section documented POST/PATCH
     $B/commitments. That route file was deleted and unmounted; every call
     404s. It stayed here long enough to be read as live. -->

NOTE: no hard delete (append-only JSONL at `MEMORY/commitments.jsonl`); "undo" = PATCH status.

## Memory  [SAFE writes to whitelisted files; READ search]
- Search: `GET $B/memory/search?query=<q>` (vector+FTS). Read files: `GET $B/memory/<file>`.
  **NEVER `GET $B/memory` to search.** It ignores any query param and returns
  every memory file WITH ITS FULL CONTENT -- measured at 48,484,189 bytes
  (46 MB). The path is `/memory/search` and the parameter is `query`, not `q`;
  both differ from what this file used to say, and following it cost one agent
  its whole context window.
- If search returns nothing, check `GET $B/memory/sync/status` first: results are
  always empty when `filesIndexed` is 0, and `indexRoot` tells you WHICH
  directory got indexed.
- Write a whitelisted file: `PUT $B/memory/<file> {content}` (STATIC files + `daily/` + `evolution/`).
  Undo = PUT the original content back.

## Scheduler  [SAFE toggles; COST to fire]
- `GET $B/scheduler/status` [READ]. `POST $B/scheduler/reschedule {taskName,newSchedule}` [SAFE].
- `POST $B/scheduler/stop` [SAFE], `POST $B/scheduler/reload` [SAFE].
- **[COST]** `POST $B/scheduler/start` (resumes auto-firing) and `POST $B/scheduler/run-now`
  (spawns the supervisor over all pending tasks) - do not fire in a test.

## Live-assist (voice session history)  [SAFE - it is playback/history, no agent]
Read: `GET $B/live-assist/sessions`, `GET .../sessions/<id>`. Edit/delete history:
`PATCH .../sessions/<id>/label {label}`, `DELETE .../sessions/<id>`. No model cost.

## Chat / Terminal  [COST / real-time - WebSocket only]
`/ws/chat` (send `{type:"prompt",text}` = **live LLM, spends tokens**; `{type:"abort"}` stops) and
`/ws/terminal` (`attach`/`input` = **runs a real shell**). Not for simple recipes; document only.
Safe REST: `GET $B/terminal/sessions`, `DELETE $B/terminal/sessions/<id>`.

## Live external services  [LIVE - avoid in tests]
- **Channels** (`PUT $B/channels/telegram|whatsapp`): changes the live bot; test calls hit the
  real APIs. **Registry** (`POST $B/registry/install {slug}`): downloads/installs skill code.
  **Calendars** (`POST $B/calendars/events`): real Google Calendar. **Notifications**
  (`POST $B/notifications/send`): dispatches to live channels. Read/GET is fine; mutate only
  deliberately.

## Read-only sections
`GET $B/status`, `$B/agents`, `$B/skills`, `$B/models`, `$B/logs`, `$B/events`, `$B/heartbeat`,
`$B/registry`. See `capability-map.md` for the full list.
