# Recipes: worked multi-step operations

All against `http://127.0.0.1:3001`. Auth: With `DASHBOARD_PASS` unset there is no login. With it set, same-box callers send this boot's local token: `TOK=$(cat "$EXSECAI_DATA_DIR/CONFIG/.local-token")`, then `curl -H "x-exsecai-local-token: $TOK" ...` (rewritten at every dashboard boot; send it only to 127.0.0.1, never to another host). Remote callers use `-u admin:$DASHBOARD_PASS`. Check it is up first:
`curl -s http://127.0.0.1:3001/api/status`.

## 1. Create a task, run it, poll to completion

```bash
BASE=http://127.0.0.1:3001/api
# create -> the response's `name` is the project-qualified id, e.g. GENERAL/summarize-inbox.md
curl -s -X POST $BASE/tasks -H 'content-type: application/json' -d '{
  "name":"summarize-inbox",
  "project":"GENERAL",
  "content":"# Task: Summarize inbox\nStatus: Pending\nAgent: admin-assistant\nPriority: Medium\n\n## Description\nSummarize today unread emails into 5 bullets."
}'
# per-task routes use by-name/ + the PROJECT-QUALIFIED name (GENERAL/summarize-inbox.md)
curl -s -X POST $BASE/tasks/by-name/GENERAL/summarize-inbox.md/run
# poll status until Completed/Failed
curl -s $BASE/tasks/by-name/GENERAL/summarize-inbox.md | jq '.status'
# remove when done (archive, or add /permanent)
curl -s -X DELETE $BASE/tasks/by-name/GENERAL/summarize-inbox.md
```

Verify: `GET /api/tasks?project=GENERAL` lists it; the task file exists at
`TASKS/GENERAL/summarize-inbox.md`.

NOTE: the short `/:name/...` route variants (e.g. `/tasks/summarize-inbox/run`) return
`404 Task not found` - always use `by-name/<project>/<name>.md`.

## 2. Change a setting and read it back

```bash
BASE=http://127.0.0.1:3001/api
curl -s $BASE/settings | jq .                    # current
curl -s -X PUT $BASE/settings -H 'content-type: application/json' -d '{"<key>":"<value>"}'
curl -s $BASE/settings | jq '.<key>'             # confirm
```

`PUT /api/settings` takes a PARTIAL settings object (only the keys you change). For the
exact key names/types see `updateSettings` / `SettingsConfig` in `lib/api/system.ts`.
Narrow settings have dedicated routes, e.g. `PUT /api/settings/thinking-level`.

## 3. Fire an orchestration (ralph loop / workflow / council)

```bash
BASE=http://127.0.0.1:3001/api
curl -s $BASE/ralph-loops | jq '.[].id'          # list loop ids
curl -s -X POST $BASE/ralph-loops/<id>/start     # start one
# workflows / councils are analogous - see capability-map.md for their run/start routes
```

## 4. Native task creation (no API)

When you have filesystem access, skip the API - write the file directly:

```bash
cat > TASKS/GENERAL/daily-standup.md <<'EOF'
# Task: Daily standup digest
Status: Pending
Agent: admin-assistant
Priority: Medium
Schedule: daily 08:30

## Description
Compile yesterday's completed tasks into a short digest.
EOF
```

The scheduler arms it on its next scan. See `task-file-format.md` for all fields.

## 5. Add an image that renders for the viewer (data-URI image block)

An `image` block's `src` must load in the VIEWER'S browser; an external hotlink can
render blank even when it returns HTTP 200 to `curl`/server fetch (a viewer's Chrome
was observed silently blocking `upload.wikimedia.org`). Embed the picture as a
self-contained base64 `data:` URI -- image `src` has no size cap. Verified end-to-end
via REST (POST returns the block; DELETE cleans it up).

```bash
# Find <lessonId>: courses -> modules -> lessonIds
BASE=http://127.0.0.1:3001/api
curl -s "$BASE/workspaces/<wsId>/lessons/courses" | jq '.courses[].modules[].lessonIds'
LB="$BASE/workspaces/<wsId>/lessons/lessons/<lessonId>"   # note the doubled /lessons/
```

```python
# python -X utf8:  fetch (server-side is fine) -> base64 -> POST as an image block
import base64, json, urllib.request
LB = "http://127.0.0.1:3001/api/workspaces/<wsId>/lessons/lessons/<lessonId>"
raw = urllib.request.urlopen("<image-url>", timeout=60).read()
duri = "data:image/png;base64," + base64.b64encode(raw).decode()
body = json.dumps({"block": {"kind": "image", "src": duri, "alt": "...", "caption": "..."}}).encode()
req = urllib.request.Request(LB + "/blocks", data=body, headers={"content-type": "application/json"})
print(json.load(urllib.request.urlopen(req))["id"])       # -> new block id
```

Verify: `GET $LB` -> the new `image` block is in `blocks[]`. Remove one:
`DELETE $LB/blocks/<blockId>`. Body is wrapped as `{"block": {...}}`. Reorder / edit
and full block CRUD: `references/sections.md`.

## 6. Add a study deck + quiz to a lesson (flashcards done right)

Upgrade the native single `flashcard`/`quiz` blocks (one card / one question, no
navigation, no "why") to interactive study widgets. Formulate the content per
`references/study-card-design.md` FIRST (atomic, recall-not-recognition, fix
interference, cloze blank at the end), then drop in a template and edit its data array.

```bash
LB=http://127.0.0.1:3001/api/workspaces/<wsId>/lessons
LID=<lessonId>; T=.pi/skills/exsecai-operate/templates/lessons
add(){ curl -s -X POST $LB/lessons/$LID/blocks -H 'content-type: application/json' \
  -d "$(jq -c '{block: .}' "$T/$1.json")"; }
add flashcard-deck-typed     # term / cloze / image cards, next/prev/flip/shuffle
add quiz-spaced-review       # reveal -> Got it / Almost / Missed, missed cards re-queue
```

Then edit each widget's `js` data array (CARDS / QUESTIONS) to your real content via
`PATCH $LB/lessons/$LID/blocks/<blockId>` `{"patch":{"js":"..."}}`. Image cards need a
`data:` URI `src` (recipe #5). To replace the natives, `DELETE` the old
`flashcard`/`quiz` blocks. Widgets render in a fixed 360px iframe -- keep decks compact
and let long faces scroll. Verify a widget's JS runs before shipping: syntax-check with
`node --check`, or serve it over http and open it through the smart-crawler headed
bridge (dom-mode eval cannot reach `file://`).

## Notes

- Names with slashes/special chars: the `/by-name/<name>` routes URL-encode the name.
- Everything here is a thin call; the agent (LLM) is the brain - the app is eyes + hands.
- Full endpoint list + typed shapes: `capability-map.md`.
