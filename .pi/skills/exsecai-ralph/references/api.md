# Ralph REST API -- reference

The dashboard registers and manages loops through these endpoints. A loop run
purely from the CLI is NOT visible in the dashboard; registration is what makes
it appear.

## REST API Reference

All endpoints relative to `http://127.0.0.1:3001/api/ralph-loops`.

### Endpoint Summary

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | List all loops |
| POST | `/` | Create a new loop |
| GET | `/:id` | Get loop detail |
| PUT | `/:id` | Update loop config |
| DELETE | `/:id` | Delete loop |
| POST | `/:id/start` | Start loop |
| POST | `/:id/stop` | Stop loop |
| GET | `/:id/output` | Last 200 log lines |
| POST | `/:id/skip-critic` | (GAN) Skip critic for the next iteration |
| DELETE | `/:id/stuck-critic` | (GAN) Delete STUCK-CRITIC.md to resume a stuck loop |
| GET | `/:id/prd` | Read + parse PRD |
| PUT | `/:id/prd` | Update PRD content |
| GET | `/:id/progress` | Read progress.md |
| GET | `/:id/files/tree` | Directory listing |
| GET | `/:id/files/content` | Read file |
| POST | `/:id/files/content` | Save file |
| POST | `/:id/files/create` | Create file/dir |
| DELETE | `/:id/files` | Delete file/dir |
| PUT | `/:id/files/rename` | Rename file/dir |
| GET | `/templates` | List PRD templates |

### Create a Loop

**PRD mode (default):**
```
POST /api/ralph-loops
Content-Type: application/json

{
  "name": "My Feature",
  "directory": "/absolute/path/to/project",
  "agent": "pi",
  "maxIterations": 10,
  "prdContent": "# PRD: My Feature\n..."
}
```

**GAN mode (generator + adversarial critic):**
```
POST /api/ralph-loops
Content-Type: application/json

{
  "name": "My Feature (GAN)",
  "directory": "/absolute/path/to/project",
  "agent": "pi",
  "mode": "gan",
  "runtime": "pi",
  "criticEnabled": true,
  "stuckThreshold": 3,
  "maxIterations": 10,
  "prdContent": "# PRD: My Feature\n## Rubric\n..."
}
```

**Evolve mode:**
```
POST /api/ralph-loops
Content-Type: application/json

{
  "name": "My Evolve",
  "directory": "/absolute/path/to/project",
  "agent": "pi",
  "mode": "evolve",
  "maxIterations": 20,
  "stuckThreshold": 3,
  "evolveContent": "# Evolve: My Goal\n## Goal\n...\n## Verification\npython evaluate.py"
}
```

**Required by mode:**
- PRD/GAN: `name`, `directory`, `prdContent`
- Evolve: `name`, `directory`, `evolveContent`

**Optional for all:** `agent` (default `"pi"`), `model`, `maxIterations` (default `50`), `stuckThreshold` (default `3`).
**GAN extras:** `runtime` (`"pi"` or `"claude-code"`), `criticEnabled` (default `true`).
**PRD and goal extra:** `devin` -- memory (transcripts, index, runner record; see SKILL.md) is ON by default; `false` starts ralph with `--classic`. `true` with any other mode is a 400. Also settable later with `PUT /:id {"devin": false}`.

> **`agent` and `model` are the loop DEFAULTS, and there is no per-story API field.** Per-story model/harness lives in the PRD itself -- `Model:` / `Harness:` lines in a story section, or a `## Defaults` section -- so it travels inside `prdContent` and through a later file edit, not through this endpoint. Syntax: `prd-mode.md`.

> **`timeout` and `delay` are PUT-only.** The create handler ignores them silently -- send `"timeout": 2700000` here and the loop is still stored with the 3600000 default, with no error. Set them afterward via `PUT /api/ralph-loops/:id`, then re-read `GET /:id` to confirm the new value stuck.

Response: 201 with config object. Content written to `<directory>/<mode-file>.md`.

### Update Loop Config

```
PUT /api/ralph-loops/:id
```

**Editable** (the list in `ralph-loop-service.js#editableFields`): `name`, `agent`, `model`, `maxIterations`, `directory`, `timeout`, `delay`, `stuckThreshold`, `noGit`, `notifyOnItemComplete`, `category`, `personaPath`, `contextDir`, `promptPath`, `devin`. Returns 409 if running.

### Start / Stop

- `POST /:id/start` -- spawns process. Returns 409 if running, 400 if no PRD.
- `POST /:id/stop` -- kills process, sets idle.

### Read PRD

```
GET /api/ralph-loops/:id/prd
```

Response: `{ "content": "<markdown>", "stories": [{ "id", "title", "priority", "complete", "checkboxes" }] }`

### Update PRD

```
PUT /api/ralph-loops/:id/prd
Content-Type: application/json
{ "content": "# PRD: Updated\n..." }
```

### File Browser

All paths relative to loop directory. Path traversal prevented.

- `GET /:id/files/tree?path=<relative>&showHidden=true` -- directory tree
- `GET /:id/files/content?path=<relative>` -- file content
- `POST /:id/files/content` -- save `{path, content}`
- `POST /:id/files/create` -- create `{path, type, content?}`
- `DELETE /:id/files?path=<relative>` -- delete
- `PUT /:id/files/rename` -- rename `{oldPath, newPath}`

## Config Storage (Two-Tier)

Both files are created when you use the dashboard's "New Loop" wizard or `POST /api/ralph-loops`. From the CLI, only `--evolve` and `--workspace` register themselves (`evolve-loop.ts`, `workspace-loop.ts`); a `--prd`, `--goal` or `--gan` run started from the CLI is NOT registered and never appears in the dashboard (checked in the code 2026-09-27). To see such a loop there, create it through the API or the wizard instead.

**Pointer:** `CONFIG/ralph-loops/<id>.json` -- `{ "id": "<loop-id>", "directory": "/path" }`

**Full config:** `<directory>/ralph-loop.json` -- all fields (id, name, agent, status, etc.)

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `id` | string | (generated) | Unique loop ID |
| `name` | string | (required) | Human-readable name |
| `directory` | string | (required) | Absolute working directory |
| `agent` | string | `"pi"` | DEFAULT agent adapter; a PRD story may override it |
| `model` | string | (settings default) | DEFAULT model; a PRD story may override it |
| `maxIterations` | number | `50` | Max iterations |
| `timeout` | number | `3600000` | Per-iteration timeout (ms) |
| `delay` | number | `2000` | Inter-iteration delay (ms) |
| `status` | string | `"idle"` | `idle`, `running`, `complete`, `failed` |
| `prdFile` | string | `"prd.md"` | PRD filename (PRD/GAN modes) |
| `evolveFile` | string | `"evolve.md"` | Evolve filename (evolve mode) |
| `progressFile` | string | `"progress.md"` | Progress filename |
| `mode` | string | `"prd"` | Loop mode: `"prd"`, `"evolve"`, `"gan"` |
| `runtime` | string | `"pi"` | (GAN only) Generator runtime: `"pi"` or `"claude-code"` |
| `criticEnabled` | boolean | `true` | (GAN only) Whether the critic runs after each generator pass |
| `stuckThreshold` | number | `3` | (GAN/evolve) Failures before story/loop is marked STUCK |

Enriched at read time: `storiesTotal`, `storiesDone`, `isProcessAlive`.
