# Hooks: trigger ExSecAI from the outside world

## What hooks are (plain)

Hooks are **inbound webhooks**. Anything outside ExSecAI - a `curl`, a GitHub Action,
Zapier/IFTTT, a phone Shortcut button, another server, a cron on a different machine -
can hit a URL on your dashboard and make ExSecAI **do something**: wake the agent, create
and run a task, or fire a pre-defined shortcut. It is how you trigger the system without
opening the UI. (This is the *inbound* sibling of task `Trigger:` fields, which poll/receive
events for one task; hooks are a general front door.)

Routes live under **`/hooks/*`** (NOT `/api/...`) and use their own **bearer token**,
separate from the dashboard login.

## Setup (bootstrap) - important gotcha

The `/hooks/*` surface returns **`503` until hooks are `enabled` AND a `token` is set** -
this includes the config endpoint itself, and it applies **even on localhost** (the
localhost bypass only skips the token, it does not skip the enabled+token gate). So you
cannot turn hooks on through the API. Bootstrap ONE of these ways:

1. **Dashboard** -> Settings -> Hooks: toggle on, set a token. (Easiest.)
2. **Edit the file** `CONFIG/hooks-config.json`:
   ```json
   { "enabled": true, "token": "<a long random secret>", "rateLimitPerMinute": 60,
     "allowedAgentIds": [], "mappings": {}, "defaults": { "project": "GENERAL", "notifyOnFire": false } }
   ```
Once enabled, `GET/PUT /hooks/config` work. `GET` masks the token as `***`; PUT with
`token:"***"` leaves it unchanged (so you never need to know the real token to edit config).

## The endpoints

| Endpoint | Body | What it does | Cost |
|---|---|---|---|
| `GET /hooks/config` | - | read config (token masked) | free |
| `PUT /hooks/config` | `{enabled?, token?, rateLimitPerMinute?, allowedAgentIds?, mappings?, defaults?}` | update config | free |
| `POST /hooks/wake` | `{text, mode}` | `mode:"now"` wakes the heartbeat task **immediately (spawns the supervisor -> runs an agent)**; `mode:"next-heartbeat"` just queues `text` for the next scheduled heartbeat | now = **$**, next-heartbeat = free |
| `POST /hooks/agent` | `{message, agentId?, channel?, model?, priority?, project?}` | creates a task from `message` and **runs it** (spawns supervisor), OR routes `message` to a `channel` (Telegram) | **$** |
| `POST /hooks/<name>` | `{...}` | fires a **named mapping** from `config.mappings` (below) | **$** (spawns) |

## Mappings (the powerful bit)

Define named shortcuts in `config.mappings`, then anything can fire them by name.

```bash
# add a mapping that runs an existing task when POSTed
curl -s -X PUT http://127.0.0.1:3001/hooks/config -H 'content-type: application/json' -d '{
  "mappings": { "deploy": { "type": "task", "taskName": "Work/deploy.md" } }
}'
```
- `type:"task"` -> `taskName` (a `<project>/<file>.md`): sets that task `Pending` and runs it.
- `type:"agent"` -> `agentId` (+ optional `channel`, `model`, `priority`, `project`): builds a
  task from the POST body's `message` and runs it (or routes to a channel).

## Fire recipes (once enabled)

```bash
# localhost fires WITHOUT the token (localhost bypass, but hooks must be enabled+token-set)
curl -s -X POST http://127.0.0.1:3001/hooks/deploy

# remote MUST send the bearer token
curl -s -X POST https://your-host:3001/hooks/deploy -H "Authorization: Bearer <token>"

# one-off: create+run a task straight from a webhook payload
curl -s -X POST http://127.0.0.1:3001/hooks/agent -H 'content-type: application/json' \
  -d '{"message":"Summarize today PRs","agentId":"admin-assistant","priority":"Medium"}'

# leave a note for the agent WITHOUT spawning anything now
curl -s -X POST http://127.0.0.1:3001/hooks/wake -H 'content-type: application/json' \
  -d '{"text":"remember to check the deploy","mode":"next-heartbeat"}'
```

## Real uses
- GitHub push -> `POST /hooks/run-tests` runs your test task.
- Zapier/IFTTT/email filter -> `POST /hooks/agent` spins up a task from the trigger.
- Phone Shortcut button -> `POST /hooks/wake {mode:"now"}` wakes the agent on demand.
- Cron on another box -> `POST /hooks/<mapping>` fires a scheduled job cross-machine.

## Safety
- `wake:now`, `agent`, and any `<name>` mapping fire **spawn the supervisor and spend money**.
  `wake:next-heartbeat` and all config CRUD are free.
- Rate-limited (`rateLimitPerMinute`, default 60). Set `defaults.notifyOnFire:true` to get a
  notification whenever a hook fires. Keep the token secret; rotate it by PUT `{token:"new"}`.
