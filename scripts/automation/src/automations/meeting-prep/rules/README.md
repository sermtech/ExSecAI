# meeting-prep (backlog W4, copied for W6)

The day before a meeting, stage ONE Gmail draft holding a suggested agenda and a
short devotional, and tell the owner on Telegram. It never sends mail
(`gmail-send` is not in the derived `uses`). It is NOT armed: arming is the
owner's (When tab, then Plan approval).

## How to arm

- When: daily 8:00 AM. The run looks at TOMORROW's calendar, so one run per day
  prepares the meeting that is one day away.
- Copy it once per meeting family (elders for W4, board for W6) with
  `node --import tsx/esm scripts/new-automation.js meeting-prep <name>`, then edit
  the settings node of each copy. Each copy has its own `data/` folder, so the
  theme list and the used-themes ledger are per copy.
- Set `Automation Account:` on the task. Every google call runs as that mailbox.

## Placeholders (each refused by a guard that names the setting)

| Setting | Shipped value | Waits on |
|---|---|---|
| `calendarKeyword` | `CHANGE-ME-KEYWORD` | backlog W4 question 1: the rule for "every x day". Recommended and built here: read the CALENDAR and fire the day before, so the keyword is the word in the event title. The owner has not confirmed. |
| `minutesFolderId` | `CHANGE-ME-FOLDER-ID` | backlog W4 question 2: which Drive folder holds the minutes. |
| `themesMonthRule` | `once-per-calendar-month` | backlog W4 question 3: "marked every month". Only this reading is implemented (a theme already in `data/themes-used.csv` for the current month is not chosen again). Any other value is refused by name. The other reading, "the list is replaced every month", needs its own node. |

`draftTo` ships as `professor@example.org`: the owner stated it for W4, so it is a
fact and not a placeholder. Change it for a copy that goes elsewhere (W6 board:
the recipient of that draft is still an open question in backlog W6).

## Data

- `data/themes.csv` (`theme,description`) ships with three rows that all say
  EXAMPLE. A row whose theme contains the word EXAMPLE is NEVER used, so the run
  refuses ("no theme is available") until the owner has put real themes in. This
  is deliberate: an example theme must not reach a real draft to the professor.
- `data/themes-used.csv` (`eventId,month,theme,meeting,meetingDate,draftId`) ships
  with a header only and is written by the run. One row per prepared meeting,
  keyed on the calendar event id, which is also what makes a second run for the
  same meeting do nothing.

## What a run does

Refuse placeholders, read calendar events from today to today+3 (date-only bounds
are UTC midnights, so the window is generous) and keep the ones that START
tomorrow (calendar day in the machine's zone) and whose title contains the
keyword (case-insensitive). No such event: the run ends quietly, nothing
drafted, NO Telegram message (a daily "no meeting" message would be noise).
Otherwise: skip a meeting already in `themes-used.csv`; refuse an event with no
attendees; list the minutes folder, read the first two Google Docs; search mail
with the attendees over `historyDays` days; a READ-ONLY agent reads example.org;
pick a theme not used this month; ask the model for `{agenda, devotional, theme}`
against a schema; refuse a theme that is not in the offered list; stage the draft
to `draftTo`; record the meeting and theme; notify once.

## Known limits (recorded, not hidden)

- "Newest two" minutes: the catalog has no sort, and `drive-list` takes no
  order-by, so the first two Google Docs are taken IN THE ORDER DRIVE RETURNS
  THEM, which is not guaranteed to be newest first. The prompt shows each
  document's title and modified time. Fix belongs in the catalog (a `sort`
  filter) or in `gw drive-list` (an `--order-by`); reported as a catalog gap.
- Only the FIRST matching event is prepared. Two keyword matches tomorrow is not
  handled.
- Church-site news needs a web-capable harness. The agent is `pi`, read-only; if
  its tools cannot browse it must say so, and the prompt forbids filling the gap.
  Backlog G4 (web reads) is the capability that would make this a typed node.
- A retry after a failure LATER than the draft repeats nothing (the draft is at
  most once per identical arguments, and the meeting is recorded once); but a
  retry after a failure BEFORE the draft asks the model again, and a different
  answer is a different draft.
