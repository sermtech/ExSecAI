# Orchestration recipes: workflows, councils, ralph loops

Creating these only **writes config** - they do NOT run until you `POST /:id/start`
(which spends money + spawns agents). Create/delete freely; start deliberately.

All bodies below are **verified working** (created + deleted against a live server).
Delete uses the short `/:id` form (NOT `by-name/`): `DELETE /api/<resource>/<id>`.
The full request-body types live in `client/src/lib/types/{workflow,council,ralph}.ts`.

## Workflows  `POST /api/workflows`

```bash
curl -s -X POST http://127.0.0.1:3001/api/workflows -H 'content-type: application/json' -d '{
  "name":"my-workflow",
  "briefContent":"# Brief\nDo step A, then step B.",
  "topology":"linear"
}'
```
- `topology`: `linear` | `diamond` | `parallel-start` | `multi-track`. Only `name` is required.
- After create you usually `POST /api/workflows/<id>/generate` (build the graph from the brief),
  then `POST /api/workflows/<id>/start`. Stop: `/stop`. Delete: `DELETE /api/workflows/<id>`.

## Councils  `POST /api/councils`

A council **requires a non-empty panel** (>=1 seat). `question`+`rounds` alone -> `400`.

```bash
curl -s -X POST http://127.0.0.1:3001/api/councils -H 'content-type: application/json' -d '{
  "name":"my-council",
  "question":"Should we ship X?",
  "rounds":1,
  "workflow":"quick",
  "panel":[
    {"label":"Optimist","persona":"Argues the upside"},
    {"label":"Skeptic","persona":"Finds the flaws"}
  ]
}'
```
- Seat = `{label, persona}` (both required; optional `model`).
- `workflow`: `full` | `quick` | `debate-to-consensus` | `fanout`.
- Alternatives: `POST /api/councils/from-config` (full config), or
  `POST /api/councils/suggest-panel {question}` to have the model draft a panel first.
- Run: `POST /api/councils/<id>/start`. Delete: `DELETE /api/councils/<id>`.

## Ralph loops  `POST /api/ralph-loops`  (4 modes)

**Always required:** `name`, `directory` (a real working dir), `agent`
(`pi` | `claude` | `generic`), `maxIterations`, and `mode`.

Per-mode content field + its REQUIRED sections (validated on create):

| mode | field | must contain |
|---|---|---|
| `prd` | `prdContent` | user stories (free-form; a `## Story` list) |
| `gan` | `prdContent` + `criticEnabled:true` | stories; critic reviews each iteration |
| `evolve` | `evolveContent` | a `## Goal` section |
| `goal` | `goalContent` (+ `judge:true`) | a `## Goal` AND a `## Success Criteria` section |

```bash
B=http://127.0.0.1:3001/api; DIR='C:\\path\\to\\project'
# PRD mode
curl -s -X POST $B/ralph-loops -H 'content-type: application/json' -d "{
  \"name\":\"loop-prd\",\"directory\":\"$DIR\",\"agent\":\"pi\",\"maxIterations\":10,
  \"mode\":\"prd\",\"prdContent\":\"# PRD\n## Story 1\nAs a user, I want X.\"}"
# GAN mode (adversarial critic)
curl -s -X POST $B/ralph-loops -H 'content-type: application/json' -d "{
  \"name\":\"loop-gan\",\"directory\":\"$DIR\",\"agent\":\"pi\",\"maxIterations\":10,
  \"mode\":\"gan\",\"prdContent\":\"# Stories\n- As a user, I want X.\",\"criticEnabled\":true,\"runtime\":\"pi\"}"
# EVOLVE mode (ratchet + evaluator)
curl -s -X POST $B/ralph-loops -H 'content-type: application/json' -d "{
  \"name\":\"loop-evolve\",\"directory\":\"$DIR\",\"agent\":\"pi\",\"maxIterations\":10,
  \"mode\":\"evolve\",\"evolveContent\":\"## Goal\nImprove the score.\n\n## Evaluator\nRun tests; score must not decrease.\"}"
# GOAL mode (open-ended + completion predicate)
curl -s -X POST $B/ralph-loops -H 'content-type: application/json' -d "{
  \"name\":\"loop-goal\",\"directory\":\"$DIR\",\"agent\":\"pi\",\"maxIterations\":10,
  \"mode\":\"goal\",\"judge\":true,\"goalContent\":\"## Goal\nMake all tests pass.\n\n## Success Criteria\n- Evaluator reports 100%.\"}"
```
- Optional: `model`, `guardrailsContent`, `stuckThreshold`, `category`, `runtime` (`pi`|`claude-code`).
- Edit content after create: `PUT /api/ralph-loops/<id>/prd`, `/evolve`, `/steering` `{content}`.
- Run: `POST /api/ralph-loops/<id>/start`; `/stop`; `/reset`. Delete: `DELETE /api/ralph-loops/<id>`.
- For the deep semantics of each mode, use the **`exsecai-ralph`** skill (canonical ralph tool).
