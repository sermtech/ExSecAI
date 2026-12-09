# member-occasions -- what you must fill in before arming

This automation does nothing until you (1) fill `data/members.csv`, (2) arm it. It only ever
DRAFTS mail (`gmail-draft`); the plan shows no `gmail-send`. Nothing is sent to anyone.

## When

Daily, 7:00 AM. Set it in the When tab. A run with nobody having an occasion today sends NOTHING
(no Telegram, no draft, no log line): a quiet morning is silence.

## The members table -- `data/members.csv`

Header: `name,email,birthday,anniversary,member_since`. It ships with the header only.
Dates may be `yyyy-MM-dd` or `MM/dd/yyyy`; a BLANK date is fine and simply never matches.
A non-blank cell that is not a real date STOPS the run naming the value, so fix the cell.
Feb 29 dates fire on Feb 28 in years that are not leap years.

**Birthdays and wedding anniversaries exist in NO contact file.** Measured 2026-09-28 across all
13 contact files under `MEMORY/CONTACTS/`: not one birthday or anniversary is filled in (the
Google exports have a `Birthday` column with 0 of about 110 rows filled; the MemberDB exports
have no birth-date column). Only YOU can supply them; until then only membership dates can fire.

**Seeding `member_since` from the MemberDB exports.** Their `MemberOn` column (US
`MM/dd/yyyy`) is filled for 231 of 338 members (`memberdb-ORG-church_members.csv` 280 rows,
`memberdb-Lakeside-church_members.csv` 58 rows). Copy the name, email and `MemberOn` (as
`member_since`) into `data/members.csv` yourself, in Excel or by hand. This template ships no
import script, and nothing here reads or writes the live contact files. Only 92 of 338
members have an email.

## What a run does for each member with an occasion today

- Has an email: reads the last year of mail with them, asks the model to write the message in
  your voice, and STAGES a Gmail draft to them. The draft is yours to read and send.
- Has NO email (246 of 338): no draft, because there is nobody to address. The message is
  written anyway and listed in the Telegram summary so you can paste it into WhatsApp or SMS.
- Either way one line is appended to `data/communications.csv` (date, name, email, occasion,
  channel `email-draft` or `manual`, subject, message).

One Telegram message per day lists every member and the message text.

## Rules and voice

- `rules/message.md` -- how the message is written. Edit it freely.
- Your voice comes from `/MEMORY/voice/email-voice.md`, read in place. A missing file stops the run.

## Things to know

- The model is given each member's three dates and today's date and NAMES the occasion. If two
  fall on the same day it writes for the first of birthday, wedding anniversary, membership.
- `communications.csv` opens in Excel. A cell that starts with `=`, `+`, `-` or `@` is run as a
  formula there: the message text is written by a model from your data, so read it before
  trusting a spreadsheet you share.
- Re-running the same day appends a second log line. The draft itself is written at most once
  per trigger.
- Open question (backlog W3, unanswered): is a membership anniversary a message you would
  actually send, and may web enrichment be used? Neither is built.
