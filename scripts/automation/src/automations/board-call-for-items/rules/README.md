# board-call-for-items (backlog W6, the Tuesday call)

On the first Tuesday of the month at 9:00 AM, stage ONE Gmail draft to the board
address asking for agenda items, and tell the owner on Telegram. It never sends
(`gmail-send` is not in the derived `uses`) and it is NOT armed: arming is the
owner's (When tab, then Plan approval).

## How to arm

- When: a recurrence rule, first Tuesday of the month, 9:00 AM
  (`FREQ=MONTHLY;BYDAY=1TU`). The rule lives on the task, not in this graph.
- Set `Automation Account:` on the task.
- Edit `templates/call-for-items.md` to the owner's wording. Its
  `{{ settings.boardName }}` and `{{ today | date "MMMM yyyy" }}` are filled in.

## Settings

| Setting | Shipped value | Note |
|---|---|---|
| `draftTo` | `board@example.org` | Stated by the owner in backlog W6, so a fact, not a placeholder. Refused by a guard only when it is not an email address. |
| `boardName` | `Board members` | The greeting. The owner's wording is his to choose. |

## BLOCKED, deliberately not faked: "add the agenda to that Tuesday draft"

The request says the agenda is added to the Tuesday draft afterwards. Two things
stop it, and neither is guessed around:

1. `google-all` (`gw`) has NO draft-update command: `gmail-draft` creates a new
   draft, and there is nothing to edit the one this template made.
2. Backlog W6 has an unanswered question: which "Tuesday draft" gets the
   agenda, and when the meeting is (proposed reading: the call goes out Tuesday
   and the meeting is Thursday). The template therefore states no meeting date.

Either add a draft-update command to `google-all`, or restructure so the full
agenda email is ONE draft written when the agenda is ready. The agenda itself
comes from `meeting-prep` (copy it for the board); this template does not touch it.

## At most once

The draft is a google write, so it happens at most once per trigger event: the
same event run again returns the stored draft and calls Gmail no second time.
