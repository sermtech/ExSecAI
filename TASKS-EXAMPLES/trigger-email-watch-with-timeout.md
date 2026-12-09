# Watch for reply from vendor -- chase up if silent for 2 days

Status: Pending
Agent: email-specialist
Priority: High
Trigger: email
Trigger Account: owner@example.com
Trigger Match: from:vendor@supplierco.com subject:"Quote" is:unread
Trigger Poll: 5m
Trigger Timeout: 2d
On Timeout: TASKS/Work/vendor-chase-up.md
Retry: 2
Retry Backoff: exponential
Retry Delay: 30s
On Error: TASKS/Work/vendor-email-failure-alert.md

## What these fields do

**Trigger / Trigger Account / Trigger Match / Trigger Poll** -- poll the Gmail account
every 5 minutes for unread mail from vendor@supplierco.com with "Quote" in the
subject. Each new matching message fires the task (deduped by message-id).

**Trigger Timeout: 2d** -- if no matching email arrives within 2 days of arming (or
within 2 days of the last successful fire), the daemon fires the `On Timeout` task
instead. The window is measured from `max(armedAt, lastFired)` so a real reply
resets the clock. The daemon re-arms immediately after firing the timeout branch, so
the next 2-day quiet window starts fresh. Units accepted: m, h, d.

**On Timeout: TASKS/Work/vendor-chase-up.md** -- the task to fire when the window
expires. It receives a `type: "timeout"` event payload with `{ sourceTask, armedAt,
timeoutMs }` under `messages[0]`. Use it to send a polite chase-up message.
`Trigger Timeout` without a matching `On Timeout` field throws at daemon startup (fail-fast).

**Retry: 2 / Retry Backoff: exponential / Retry Delay: 30s** -- if the agent session
fails (throws) or the task ends Failed, the supervisor retries up to 2 more times
with exponential back-off (30s, 60s). Retries complete before `On Error` fires.

**On Error: TASKS/Work/vendor-email-failure-alert.md** -- after all retries are
exhausted, the supervisor writes a dead-letter record to `MEMORY/dead-letter.jsonl`
and fires this task with a `type: "error"` event payload
(`{ sourceTask, error, attempts }` under `messages[0]`). Depth-1 chain guard: if
the error-alert task itself fails, it will NOT fire another `On Error` branch
(prevents A -> B -> A loops). Self-references are also skipped.

## Instructions

A matching email just arrived. Its details are injected above under
"## Trigger Event" (and saved at _input/event.json). The `messages` array holds
every new matching email since the last poll.

For each message:
1. Read it and extract the quoted price, delivery lead time, and any conditions.
2. USING step 1: compare against the last accepted quote saved in Drive; note any
   significant changes (price delta > 5%, lead time change, new terms).
3. USING step 2: draft a confirmation reply acknowledging receipt and any questions,
   and save it as draft-reply.md (do NOT send).
4. USING step 3: send me a Telegram message with a one-line summary of the quote
   and a link to the draft.

## Notes

- `Trigger Match` is a raw Gmail query (same syntax as the Gmail search box):
  from:, subject:, is:unread, newer_than:7d, label:..., or (a OR b).
- Each email is deduped by message-id so a re-polled inbox never fires twice for
  the same message.
- Requires the google-all skill to be authorized for the account above.
- The companion tasks (`vendor-chase-up.md`, `vendor-email-failure-alert.md`) each
  read the injected event.json to know who to address and what went wrong.
