---
Status: Pending
Priority: Medium
Agent: research-analyst
Schedule: weekly
Always Open: true
Last Run: null
Notes: Long-running journal task. Each run reads STATE.md from prior runs and rewrites it. Always Open keeps the task alive until you remove the field.
---

# Task: Piano practice journal

## Description

Help me make sustained progress on learning piano. This is a journal-mode task: each week, you will:

1. Read `_output/STATE.md` (compiled state from prior runs) for the current mission, milestones reached, open questions, and lessons learned.
2. Suggest the next concrete practice goal for this week (one focused, achievable item).
3. Update Lessons learned with what worked and what didn't from the previous week's goal.
4. Rewrite `_output/STATE.md` before finishing so next week's run can resume.

If this is the first run, STATE.md does not exist yet -- create it from the schema in your bootstrap context, copying this Description into the Mission section.

## Why This Pattern

- **Schedule: weekly** -- supervisor reschedules a fresh run every 7 days.
- **Always Open: true** -- even if you set Status to Completed, the supervisor reverts it to Pending so the journal keeps running. Remove this field when the mission is truly done.
- **No `_rework` files** -- if a run fails evaluation, the failure is appended to STATE.md "Lessons learned" and the task resets to Pending for the next run.

## STATE.md Schema (your final action each run)

```
# Mission
{copied from this Description on first run; immutable thereafter}

## Status
{1-3 sentences on where this is right now}

## Milestones reached
- YYYY-MM-DD - {append-only achievements}

## Open questions / blockers
- {what to chase next; pruned as resolved}

## Lessons learned
- {what didn't work + why; oldest pruned at cap}

## Next step
{concrete handoff for next run}
```

Keep total under ~8K tokens. Prune oldest items in each section to fit.
