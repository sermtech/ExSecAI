---
name: google-all
description: Direct Google Workspace CLI for Gmail (rich Markdown/HTML drafts, replies, draft editing, labels/archive/trash), Calendar, Drive (search, download, upload, folders, copy, move, trash, comments), Docs, Sheets, Tasks and YouTube playlists, plus a local SQLite copy of Gmail, Calendar and Tasks that syncs itself before each read (fast inbox, mail search, agenda and task queries)
---

# google-all

Direct Google Workspace CLI for Gmail, Calendar, Drive, Docs, Sheets, and Tasks. No MCP server overhead.

## Instructions

Whenever the user asks to:
- List, search, read, draft, reply to, or send emails (Gmail) -- drafts can be written in
  Markdown or HTML with signature, inline images and attachments
- List, read, revise, delete, or send existing drafts (Gmail)
- Label, archive, star, mark read, or trash mail (Gmail)
- List, create, get, or delete calendar events (Calendar), list or create calendars
- Search, list, get content, download, upload, share, copy, move, rename, trash, or comment on
  files and folders (Drive)
- Get, create, insert, append, or replace text in documents (Docs)
- Read, write, create, clear, or append spreadsheet data (Sheets)
- List, create, complete, update, or delete tasks (Tasks)

Use this CLI skill.

## Routing (binding)

- NEVER use the claude.ai Google connectors (`mcp__claude_ai_Google_Drive__*`,
  `mcp__claude_ai_Gmail__*`, `mcp__claude_ai_Google_Calendar__*`). They are denied in
  `~/.claude/settings.json`. This CLI is the only Google path.
- The one decision is which `--account` to use (`list-accounts` shows the authorized ones):
  - work items (docs shared with colleagues, the board) -> `work@example.org`
  - personal and everything else -> `owner@example.com`
  - If the context does not settle it, ASK the user.
- A 403 "The caller does not have permission" means the wrong account. Ask the user;
  do not silently retry with the other account.
- If a command fails with `invalid_grant`, run `auth-status --email <account>`. A
  `revoked`/`no_credentials` result needs `authorize --email <account>`, which opens a browser,
  so ask the user to run it.
- While the token is dead (the error JSON then carries a `browser_fallback` field), READS can
  go through the user's logged-in Chrome with the `smart-crawler` skill:
  `scripts/mailbox.py gmail-unread | gmail-inbox --path browser | calendar --path browser |
  tasks --path browser`. Recipes and timings: smart-crawler `references/mailbox-recipes.md`.
  Pass `--account`; it must be signed into that Chrome profile (else exit 4 naming the
  accounts that are). `mailbox.py gmail-all` reads unread mail for every one. Drafts, sends,
  labels and Drive/Docs/Sheets writes have NO browser path yet: they wait for `authorize`.
- Mail, calendar and tasks QUESTIONS ("what came in", "find the email about X", "my open
  tasks") go to the local store first (`store-*`, see "Local store" below): it syncs itself
  before answering and costs a fraction of a second. Use the live commands for anything the
  store does not hold (mail older than 12 months, Trash/Spam, full Gmail query syntax) and
  for every write.
- Read results from stdout. If a file is truly needed, write it under the project folder
  with a Windows path (`E:/...`): Windows Python cannot see Git Bash's `/tmp`.

## Quick Start -- Common Workflows

Check recent emails:
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-search --account USER@gmail.com --query "newer_than:1d" --max-results 5
```

Read a specific email:
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-read --account USER@gmail.com --message-id MSG_ID
```

Get this week's calendar:
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-list --account USER@gmail.com --time-min "2026-03-11" --time-max "2026-03-17" --max-results 50
```

Create a draft email:
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account USER@gmail.com --to recipient@example.com --subject "Subject" --body "Body text"
```

Write a rich draft in Markdown (styled HTML + plain-text version, Gmail signature):
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account USER@gmail.com --to recipient@example.com --subject "Subject" --body-file "E:/notes/email.md" --signature
```

Reply in a thread (thread, subject, recipient and Message-ID headers are filled in):
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account USER@gmail.com --reply-to MSG_ID --body-file reply.md --signature --quote
```

Search Google Drive:
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-search --account USER@gmail.com --query "budget report"
```

Replace `<SKILL_DIR>` with the absolute path to the folder containing this SKILL.md file.

## Invocation

**PRIMARY (works in all shells -- bash, PowerShell, CMD):**
```bash
uv --directory "<SKILL_DIR>" run python google_cli.py COMMAND [OPTIONS]
```

Where `<SKILL_DIR>` is the absolute path to the folder containing this SKILL.md file.

**ALTERNATIVE wrappers (if running from the skill directory):**
- Windows CMD/PowerShell: `.\gw.cmd COMMAND [OPTIONS]`
- Bash/Linux/macOS: `./gw COMMAND [OPTIONS]`

All commands output JSON: `{"status": "success", "data": {...}}` or `{"status": "error", "error": "message"}`.

## Setup / Authorization

Before using any command, the account must be authorized:

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py authorize --email USER@gmail.com
```

This opens a browser for OAuth consent. Credentials are stored in `~/.google_workspace_mcp/credentials/` (path preserved for compatibility with pre-existing credentials).

**Scope defaults:** `authorize` requests scopes only for the six services the CLI implements (gmail, calendar, drive, docs, sheets, tasks). Do NOT add more scopes than you need -- requesting scopes for APIs not enabled in the OAuth Cloud project makes Google reject the whole consent request with `Error 400: invalid_request`. If you later need another service (e.g. youtube), opt in explicitly:

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py authorize --email USER@gmail.com --scopes gmail,calendar,drive,youtube
```

**Health check:** tokens get silently revoked (password change, security event). Run this to detect it before commands start failing with `invalid_grant`:

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py auth-status --email USER@gmail.com
```

Returns `valid` (with granted scopes), `revoked`, `invalid`, or `no_credentials`.

You can override credential/client-secret locations with environment variables:
- `WORKSPACE_MCP_CREDENTIALS_DIR` or `GOOGLE_MCP_CREDENTIALS_DIR` -- custom credential directory
- `GOOGLE_CLIENT_SECRET_PATH` or `GOOGLE_CLIENT_SECRETS` -- path to client_secret.json
- `GOOGLE_OAUTH_CLIENT_ID` + `GOOGLE_OAUTH_CLIENT_SECRET` -- OAuth client credentials directly

To list authorized accounts:

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py list-accounts
```

## Multi-Account Support

Every API command requires `--account EMAIL`. Multiple accounts can be authorized and used independently.

---

## Commands Reference

### Gmail

**gmail-search** -- Search/list messages. Returns id, threadId, subject, from, date, and snippet for each result.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-search --account user@gmail.com --query "newer_than:1d" --max-results 10
```

Options:
- `--account EMAIL` (required) -- Google account email
- `--query TEXT` (required) -- Gmail search query (e.g., "from:boss", "newer_than:7d", "subject:invoice")
- `--max-results N` (optional, default 10) -- Maximum number of results
- `--page-token TOKEN` (optional) -- Pagination token from a previous search

**gmail-read** -- Get a specific Gmail message with full content.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-read --account user@gmail.com --message-id MSG_ID
```

Options:
- `--account EMAIL` (required)
- `--message-id ID` (required) -- The unique message ID from gmail-search results

**gmail-draft** -- Create a draft email. Returns draftId, messageId, threadId.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account user@gmail.com --to recipient@example.com --subject "Meeting notes" --body "Here are the notes..."
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account user@gmail.com --to recipient@example.com --subject "Signed form" --body "Attached." --attach "E:/docs/form.pdf" --attach "E:/docs/id.png"
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account user@gmail.com --to recipient@example.com --subject "Update" --body-file "E:/notes/update.md" --signature
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account user@gmail.com --reply-to MSG_ID --reply-all --quote --body-file reply.md --signature --attach minutes.pdf
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft --account user@gmail.com --subject "Check" --body-file update.md --dry-run --out ./preview
```

Composing options (shared by `gmail-draft` and `gmail-send`):
- `--account EMAIL` (required)
- `--subject TEXT` -- Email subject. Required unless `--reply-to` is given
- `--body TEXT` / `--body-file PATH` -- exactly one is required. A body file is read as UTF-8; prefer it for anything longer than a line (no shell quoting, no Windows command-line limit)
- `--body-format plain|html|markdown` (optional) -- default is inferred from the file extension (`.md`/`.markdown` markdown, `.html`/`.htm` html, `.txt` plain), else `plain` for `--body`. Any other extension needs an explicit format
- `--style letter|none` (optional, default `letter`) -- styling for markdown bodies: readable font, 640px width, bordered tables; CSS is inlined so every mail client keeps it
- `--to`, `--cc`, `--bcc` (optional) -- comma-separated addresses
- `--from-email EMAIL` (optional) -- Send-As alias; must be configured on the account, else error
- `--signature` (optional) -- append the Gmail signature of the From address (default alias when no `--from-email`). Errors if that alias has no signature
- `--reply-to MESSAGE_ID` (optional) -- Gmail message ID being answered. Fills threadId, In-Reply-To, References, `Re:` subject and To (Reply-To, else From; for your own message, its original To). Explicit `--to`/`--subject` override. Cannot be combined with `--thread-id`/`--in-reply-to`/`--references`
- `--reply-all` (optional, needs `--reply-to`) -- Cc the original To and Cc, minus your own addresses
- `--quote` (optional, needs `--reply-to`) -- append the original message as a Gmail-style quote
- `--thread-id`, `--in-reply-to`, `--references` (optional) -- manual threading. A thread ID Gmail does not know (e.g. one copied from a Gmail web URL) is an error, never a stray standalone message
- `--attach PATH` (optional, repeatable) -- local file to attach
- `--dry-run --out DIR` (optional) -- build only: writes `message.eml` and, for HTML bodies, `preview.html` (open it in a browser to check the look); creates nothing in Gmail

What gets built:
- `plain`: one text/plain part.
- `markdown` / `html`: multipart/alternative with a text part and an HTML part. For markdown the text part IS the Markdown source; for html it is converted keeping paragraphs, bullets and links as `text (url)`. Single line breaks in Markdown are kept (sign-offs like "Sincerely,\nOwner" stay on two lines).
- Local images referenced in the body (`![logo](logo.png)` or `<img src="E:/x.png">`) are embedded inline (cid), resolved relative to the body file. A missing image is an error. http(s) images are left as links.

Fails before anything is created when: a file or image is missing, attachments plus inline images exceed Gmail's 25 MB, or the HTML part exceeds 100 KB (Gmail clips messages near 102 KB and hides the rest behind "View entire message").

**gmail-send** -- Send an email message. Same composing options as `gmail-draft`; a recipient is required (`--to` or `--reply-to`). Returns messageId, threadId.

POLICY: For sending emails, ALWAYS use `gmail-draft` instead. Direct sending is disabled by policy. Use `gmail-send` ONLY when your task explicitly includes `AllowedActions: gmail-send`.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-send --account user@gmail.com --to recipient@example.com --subject "Hello" --body "Content here"
```

**gmail-thread** -- Get a complete Gmail conversation thread with all messages.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-thread --account user@gmail.com --thread-id THREAD_ID
```

Options:
- `--account EMAIL` (required)
- `--thread-id ID` (required) -- The unique thread ID

**gmail-labels** -- List all labels in a Gmail account.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-labels --account user@gmail.com
```

Options:
- `--account EMAIL` (required)

**gmail-download-attachment** -- Download an attachment from a Gmail message to a local directory. If the message has one attachment it is chosen automatically; otherwise select with `--attachment-id` or `--filename` (fails with the list of names if ambiguous). Returns saved_path, filename, mimeType, size_bytes.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-download-attachment --account user@gmail.com --message-id MSG_ID --output-dir ./downloads --filename minutes.docx
```

Options:
- `--account EMAIL` (required)
- `--message-id ID` (required) -- The message that holds the attachment
- `--output-dir DIR` (required) -- Local directory to save into (created if needed)
- `--attachment-id ID` (optional) -- Specific attachment ID to download
- `--filename NAME` (optional) -- Attachment filename to match

#### Drafts: list, read, revise, delete, send

**gmail-drafts-list** -- List drafts: draftId, messageId, threadId, to, cc, subject, date, snippet.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-drafts-list --account user@gmail.com --query "to:alex" --max-results 10
```

Options: `--account` (required), `--query TEXT` (Gmail search syntax), `--max-results N` (default 10).

**gmail-draft-get** -- One draft with headers, raw text and HTML bodies, and attachment metadata.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft-get --account user@gmail.com --draft-id DRAFT_ID
```

**gmail-draft-update** -- Revise a draft in place (same draft, same thread). Patch semantics: every field you do not pass is kept, including To/Cc/Subject, threading headers and existing attachments.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft-update --account user@gmail.com --draft-id DRAFT_ID --body-file email-v2.md --signature
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft-update --account user@gmail.com --draft-id DRAFT_ID --subject "Re: Minutes (signed)"
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft-update --account user@gmail.com --draft-id DRAFT_ID --attach v2.pdf
```

Options:
- `--account EMAIL`, `--draft-id ID` (required)
- `--to`, `--cc`, `--bcc`, `--subject`, `--from-email` (optional) -- replace that header
- `--body` / `--body-file`, `--body-format`, `--style` (optional) -- replace the body (same rules as `gmail-draft`)
- `--signature` (optional) -- only together with a new body
- `--attach PATH` (repeatable) -- REPLACES the existing attachments; `--no-attachments` removes them

**gmail-draft-delete** -- Permanently delete a draft. Confirm with the user first.

**gmail-draft-send** -- Send an existing draft. Same policy as `gmail-send`: only with `AllowedActions: gmail-send`.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-draft-delete --account user@gmail.com --draft-id DRAFT_ID
```

An unknown draft ID returns `Draft not found: <id>`.

#### Triage: labels, archive, star, read state, trash

**gmail-modify** -- Change labels on messages, threads, or the messages matching a query.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-modify --account user@gmail.com --message-id MSG_ID --archive --read
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-modify --account user@gmail.com --thread-id THREAD_ID --add "Club/Board" --star
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-modify --account user@gmail.com --query "from:newsletter older_than:30d in:inbox" --max 50 --archive --dry-run
```

Options:
- `--account EMAIL` (required)
- Exactly one target: `--message-id ID` (repeatable), `--thread-id ID` (repeatable), or `--query TEXT` with `--max N` (required, at most 500)
- `--add LABEL`, `--remove LABEL` (repeatable) -- label names (case-insensitive) or IDs. An unknown label is an error and nothing changes; create it with `gmail-label-create`
- Shortcuts: `--archive` (remove INBOX), `--star`, `--unstar`, `--read`, `--unread`
- `--dry-run` -- list what would change (with subjects for `--query`), change nothing. ALWAYS dry-run a `--query` first and show the user the matches.

**gmail-trash** / **gmail-untrash** -- Move a message or thread to Trash, or restore it (untrash brings back its previous labels). Never deletes permanently. Confirm with the user before trashing.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-trash --account user@gmail.com --message-id MSG_ID
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-untrash --account user@gmail.com --thread-id THREAD_ID
```

**gmail-label-create** -- Create a label; nest with `/` (e.g. `Club/Board`). An existing name is an error.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py gmail-label-create --account user@gmail.com --name "Club/Board"
```

---

### Calendar

**calendar-list** -- List events from a Google Calendar within a time range.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-list --account user@gmail.com --time-min "2026-02-24T00:00:00Z" --time-max "2026-02-25T00:00:00Z"
```

Options:
- `--account EMAIL` (required)
- `--time-min DATETIME` (optional, defaults to now) -- Start of time range (ISO 8601, e.g., "2026-02-24T00:00:00Z" or "2026-02-24")
- `--time-max DATETIME` (optional) -- End of time range (ISO 8601)
- `--max-results N` (optional, default 10)
- `--calendar-id ID` (optional, default "primary")
- `--query TEXT` (optional) -- Free-text search term

Output: `{"events": [...]}`, recurring series expanded into single instances. Each event has
`id, summary, start, end, location, description, htmlLink, attendees, recurringEventId, organizer`.
`recurringEventId` is the series id (`""` for a one-off); `organizer` is the organizer's email
(`""` if absent). Each attendee has `email, responseStatus, organizer, optional, displayName, self`;
`self: true` marks the authorized account's own entry, `displayName` is `""` when Google has none.

**calendar-create** -- Create a new calendar event.

POLICY: Do not create calendar events directly. Present event details to user for confirmation before creating. Use `calendar-create` ONLY when your task explicitly includes `AllowedActions: calendar-create`.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-create --account user@gmail.com --summary "Team Meeting" --start "2026-02-25T15:00:00Z" --end "2026-02-25T16:00:00Z"
```

Options:
- `--account EMAIL` (required)
- `--summary TEXT` (required) -- Event title
- `--start DATETIME` (required) -- Start time (ISO 8601, e.g., "2026-02-25T15:00:00Z" or "2026-02-25" for all-day)
- `--end DATETIME` (required) -- End time (ISO 8601)
- `--description TEXT` (optional) -- Event description
- `--location TEXT` (optional) -- Event location
- `--calendar-id ID` (optional, default "primary")
- `--attendees EMAILS` (optional) -- Comma-separated list of attendee email addresses
- `--timezone TZ` (optional) -- Timezone string, e.g., "America/New_York"

**calendar-update** -- Update an existing calendar event (partial patch). Only provided fields are changed.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-update --account user@gmail.com --event-id EVENT_ID --summary "Updated Title"
```

Options:
- `--account EMAIL` (required)
- `--event-id ID` (required) -- The event to update
- `--calendar-id ID` (optional, default "primary")
- `--summary TEXT` (optional) -- New event title
- `--start DATETIME` (optional) -- New start time (ISO 8601)
- `--end DATETIME` (optional) -- New end time (ISO 8601)
- `--description TEXT` (optional) -- New description
- `--location TEXT` (optional) -- New location
- `--attendees EMAILS` (optional) -- Comma-separated attendee emails
- `--timezone TZ` (optional) -- Timezone string, e.g., "America/New_York"

**calendar-get** -- Get a single calendar event by ID.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-get --account user@gmail.com --event-id EVENT_ID
```

Options:
- `--account EMAIL` (required)
- `--event-id ID` (required) -- The unique event ID
- `--calendar-id ID` (optional, default "primary")

**calendar-delete** -- Delete a calendar event.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-delete --account user@gmail.com --event-id EVENT_ID
```

Options:
- `--account EMAIL` (required)
- `--event-id ID` (required) -- The unique event ID
- `--calendar-id ID` (optional, default "primary")

**calendar-calendars** -- List all calendars accessible to the authenticated user.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-calendars --account user@gmail.com
```

Options:
- `--account EMAIL` (required)

**calendar-new** -- Create a NEW secondary calendar (not an event).

POLICY: Never create a calendar without explicit permission from the user in this
conversation. Propose the exact name, timezone and description, ask, and wait for a
yes. Creating a calendar is a persistent, account-level change that other tools and
devices will see; treat it like `calendar-create`, and do not treat a general request
("make a place for my due dates") as permission to create the calendar itself.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py calendar-new --account user@gmail.com --summary "Classes" --description "Course due dates" --timezone America/New_York
```

Options:
- `--account EMAIL` (required)
- `--summary NAME` (required) -- the calendar's name
- `--description TEXT` (optional)
- `--timezone TZ` (optional, default "America/New_York") -- IANA name, e.g. America/Phoenix

Returns JSON with the new calendar `id`; pass that id to `calendar-create --calendar-id`
to put events on it. Also apply the `calendar-create` permission policy to any bulk
loading of events onto a newly created calendar.

---

### Drive

**drive-search** -- Search files in Google Drive.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-search --account user@gmail.com --query "budget report"
```

Options:
- `--account EMAIL` (required)
- `--query TEXT` (required) -- Search query. Supports free text or Drive search operators (e.g., "name contains 'Project'", "mimeType = 'application/pdf'")
- `--max-results N` (optional, default 10)

**drive-list** -- List files and folders in a Drive folder.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-list --account user@gmail.com --folder-id root
```

Options:
- `--account EMAIL` (required)
- `--folder-id ID` (optional, default "root") -- Folder ID to list contents of
- `--max-results N` (optional, default 20)

**drive-get** -- Get the content and metadata of a Drive file.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-get --account user@gmail.com --file-id FILE_ID
```

Options:
- `--account EMAIL` (required)
- `--file-id ID` (required) -- The Drive file ID

Note: Google Docs/Sheets/Slides are exported as text/CSV. Other files are downloaded and decoded as UTF-8.

**drive-download** -- Download a Drive file to disk. Regular files are saved as raw bytes; Google-native files (Docs/Sheets/Slides/Drawings) are exported (default docx/xlsx/pptx/pdf, or pick with `--export-format`). Provide at least one of `--output-path` or `--output-dir`. Returns saved_path, name, mimeType, size_bytes.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-download --account user@gmail.com --file-id FILE_ID --output-dir ./downloads
uv --directory "<SKILL_DIR>" run python google_cli.py drive-download --account user@gmail.com --file-id DOC_ID --output-dir ./downloads --export-format pdf
```

Options:
- `--account EMAIL` (required)
- `--file-id ID` (required) -- The Drive file ID
- `--output-path PATH` (optional) -- Exact local path to write to
- `--output-dir DIR` (optional) -- Directory to write into using the Drive file name
- `--export-format FMT` (optional) -- For Google-native files only: pdf, docx, xlsx, pptx, csv, txt

**drive-share** -- Share a Drive file with a user.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-share --account user@gmail.com --file-id FILE_ID --email collaborator@example.com --role writer
```

Options:
- `--account EMAIL` (required)
- `--file-id ID` (required) -- The Drive file ID to share
- `--email EMAIL` (required) -- Email address of the person to share with
- `--role ROLE` (optional, default "reader") -- Permission role: "reader", "commenter", or "writer"

#### Drive write commands

All of these accept shared-drive items. Folder IDs may be shortcuts; they are resolved.

**drive-upload** -- Upload a local file. Returns id, name, mimeType, webViewLink, parents, created.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-upload --account user@gmail.com --file "E:/docs/minutes.pdf" --folder-id FOLDER_ID
uv --directory "<SKILL_DIR>" run python google_cli.py drive-upload --account user@gmail.com --file "E:/docs/budget.xlsx" --folder-id FOLDER_ID --convert
```

Options:
- `--account EMAIL`, `--file PATH` (required)
- `--folder-id ID` (optional, default My Drive root)
- `--name NAME` (optional, default the local file name; with `--convert`, the name without extension)
- `--convert` (optional) -- docx to Google Doc, xlsx/csv to Google Sheet, pptx to Google Slides; any other type is an error
- `--if-exists error|skip|new` (optional, default `error`) -- Drive allows duplicate names, so by default a second upload of the same name fails. `skip` returns the existing file (created=false); `new` uploads a duplicate. To replace a file's content, use `drive-update-content`

**drive-update-content** -- Upload a new revision of an existing file; the ID and share link stay the same. Refuses Google-native files.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-update-content --account user@gmail.com --file-id FILE_ID --file "E:/docs/minutes-v2.pdf"
```

**drive-mkdir** -- Create a folder, or return the existing one of that name in that parent (created=false).

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-mkdir --account user@gmail.com --name "2026 Minutes" --parent-id FOLDER_ID
```

**drive-copy** -- Copy a file; or with `--recursive`, a whole folder tree. A tree copy skips names already present at the destination (so a rerun resumes), retries rate-limit/server errors, and returns copied/skipped/failed counts. Any failure makes the command return an error listing the failed files.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-copy --account user@gmail.com --file-id FILE_ID --name "Copy for Alex" --folder-id FOLDER_ID
uv --directory "<SKILL_DIR>" run python google_cli.py drive-copy --account user@gmail.com --file-id SHARED_FOLDER_ID --folder-id DEST_ID --name "Team photos" --recursive
```

Options: `--account`, `--file-id` (required); `--name`, `--folder-id`, `--recursive` (optional; a folder without `--recursive` is an error).

**drive-move** -- Move a file or folder into another folder (replaces its parents).

**drive-rename** -- Rename a file or folder.

**drive-trash** -- Move to Drive's trash, or `--restore`. Never deletes permanently. Confirm with the user before trashing.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-move --account user@gmail.com --file-id FILE_ID --folder-id FOLDER_ID
uv --directory "<SKILL_DIR>" run python google_cli.py drive-rename --account user@gmail.com --file-id FILE_ID --name "Minutes 2026-01-15 SIGNED.pdf"
uv --directory "<SKILL_DIR>" run python google_cli.py drive-trash --account user@gmail.com --file-id FILE_ID
uv --directory "<SKILL_DIR>" run python google_cli.py drive-trash --account user@gmail.com --file-id FILE_ID --restore
```

**drive-comments** -- List comments with their replies, quoted text, authors and dates. Resolved comments only with `--include-resolved`.

**drive-comment-reply** -- Reply to a comment; `--resolve` also resolves it. The reply is visible to everyone on the file.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py drive-comments --account user@gmail.com --file-id DOC_ID
uv --directory "<SKILL_DIR>" run python google_cli.py drive-comment-reply --account user@gmail.com --file-id DOC_ID --comment-id COMMENT_ID --content "Fixed in v2." --resolve
```

---

### Docs

**docs-get** -- Get the full text content of a Google Doc.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py docs-get --account user@gmail.com --document-id DOC_ID
```

Options:
- `--account EMAIL` (required)
- `--document-id ID` (required) -- The document ID

**docs-create** -- Create a new Google Doc, optionally with initial content.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py docs-create --account user@gmail.com --title "Meeting Notes" --content "Notes from today's meeting..."
```

Options:
- `--account EMAIL` (required)
- `--title TEXT` (required) -- Title of the new document
- `--content TEXT` (optional) -- Initial text content to insert

**docs-insert** -- Insert text at a specific position in a Google Doc.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py docs-insert --account user@gmail.com --document-id DOC_ID --text "New paragraph here" --index 1
```

Options:
- `--account EMAIL` (required)
- `--document-id ID` (required) -- The document ID
- `--text TEXT` (required) -- Text to insert
- `--index N` (optional, default 1) -- Position to insert at (1-based, after section break)

**docs-append** -- Append text to the end of a Google Doc.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py docs-append --account user@gmail.com --document-id DOC_ID --text "Additional content at the end"
```

Options:
- `--account EMAIL` (required)
- `--document-id ID` (required) -- The document ID
- `--text TEXT` (required) -- Text to append

**docs-replace** -- Find and replace text throughout a Google Doc.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py docs-replace --account user@gmail.com --document-id DOC_ID --find "old text" --replace "new text" --match-case
```

Options:
- `--account EMAIL` (required)
- `--document-id ID` (required) -- The document ID
- `--find TEXT` (required) -- Text to search for
- `--replace TEXT` (required) -- Text to replace with
- `--match-case` (optional flag) -- Match case exactly (default: case-insensitive)

---

### Sheets

**sheets-read** -- Read cell values from a range in a Google Sheet.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py sheets-read --account user@gmail.com --spreadsheet-id SHEET_ID --range "Sheet1!A1:D10"
```

Options:
- `--account EMAIL` (required)
- `--spreadsheet-id ID` (required) -- The spreadsheet ID
- `--range TEXT` (required) -- A1 range notation (e.g., "Sheet1!A1:D10", "A1:Z100")

**sheets-write** -- Write cell values to a range in a Google Sheet.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py sheets-write --account user@gmail.com --spreadsheet-id SHEET_ID --range "Sheet1!A1" --values '[["Name","Score"],["Alice","95"],["Bob","87"]]'
```

Options:
- `--account EMAIL` (required)
- `--spreadsheet-id ID` (required) -- The spreadsheet ID
- `--range TEXT` (required) -- A1 range notation
- `--values JSON` (required) -- 2D array as a JSON string (e.g., `[["a","b"],["c","d"]]`)
- `--value-input-option OPT` (optional, default "USER_ENTERED") -- "RAW" or "USER_ENTERED"

**sheets-get** -- Get metadata about a spreadsheet including its sheets.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py sheets-get --account user@gmail.com --spreadsheet-id SHEET_ID
```

Options:
- `--account EMAIL` (required)
- `--spreadsheet-id ID` (required) -- The spreadsheet ID

**sheets-create** -- Create a new Google Spreadsheet.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py sheets-create --account user@gmail.com --title "Budget 2026" --sheet-names "Q1,Q2,Q3,Q4"
```

Options:
- `--account EMAIL` (required)
- `--title TEXT` (required) -- Title of the new spreadsheet
- `--sheet-names TEXT` (optional) -- Comma-separated list of sheet names to create

**sheets-clear** -- Clear all values in a range of a Google Sheet.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py sheets-clear --account user@gmail.com --spreadsheet-id SHEET_ID --range "Sheet1!A1:D10"
```

Options:
- `--account EMAIL` (required)
- `--spreadsheet-id ID` (required) -- The spreadsheet ID
- `--range TEXT` (required) -- A1 range notation to clear

**sheets-append** -- Append rows to a sheet after the last row with data.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py sheets-append --account user@gmail.com --spreadsheet-id SHEET_ID --range "Sheet1!A:D" --values '[["Eve","92"],["Frank","88"]]'
```

Options:
- `--account EMAIL` (required)
- `--spreadsheet-id ID` (required) -- The spreadsheet ID
- `--range TEXT` (required) -- A1 range to search for a table to append to (e.g., "Sheet1!A:D")
- `--values JSON` (required) -- 2D array as a JSON string
- `--value-input-option OPT` (optional, default "USER_ENTERED") -- "RAW" or "USER_ENTERED"

---

### Tasks

**tasks-lists** -- List all task lists for the authenticated user.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py tasks-lists --account user@gmail.com
```

Options:
- `--account EMAIL` (required)

**tasks-list** -- List tasks in a specific task list.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py tasks-list --account user@gmail.com --tasklist-id @default
```

Options:
- `--account EMAIL` (required)
- `--tasklist-id ID` (optional, default "@default") -- The task list ID
- `--max-results N` (optional, default 100)
- `--show-completed` (default: true) -- Include completed tasks
- `--no-show-completed` -- Exclude completed tasks
- `--show-hidden` (optional flag) -- Include hidden tasks

**tasks-create** -- Create a new task in a task list.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py tasks-create --account user@gmail.com --title "Review proposal" --notes "Check budget section" --due "2026-03-01T00:00:00Z"
```

Options:
- `--account EMAIL` (required)
- `--title TEXT` (required) -- Title of the task
- `--notes TEXT` (optional) -- Notes/description for the task
- `--due DATETIME` (optional) -- Due date in RFC 3339 format (e.g., "2026-03-01T00:00:00Z")
- `--tasklist-id ID` (optional, default "@default") -- The task list ID
- `--parent ID` (optional) -- Parent task ID for creating subtasks

**tasks-complete** -- Mark a task as completed.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py tasks-complete --account user@gmail.com --task-id TASK_ID
```

Options:
- `--account EMAIL` (required)
- `--task-id ID` (required) -- The task ID to complete
- `--tasklist-id ID` (optional, default "@default")

**tasks-update** -- Update an existing task.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py tasks-update --account user@gmail.com --task-id TASK_ID --title "Updated title" --notes "Updated notes"
```

Options:
- `--account EMAIL` (required)
- `--task-id ID` (required) -- The task ID to update
- `--tasklist-id ID` (optional, default "@default")
- `--title TEXT` (optional) -- New title
- `--notes TEXT` (optional) -- New notes
- `--status STATUS` (optional) -- New status: "needsAction" or "completed"
- `--due DATETIME` (optional) -- New due date in RFC 3339 format

**tasks-delete** -- Delete a task from a task list.

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py tasks-delete --account user@gmail.com --task-id TASK_ID
```

Options:
- `--account EMAIL` (required)
- `--task-id ID` (required) -- The task ID to delete
- `--tasklist-id ID` (optional, default "@default")

---

### YouTube

Needs the `youtube` scope, which `authorize` does not request by default: run
`authorize --email USER --scopes gmail,calendar,drive,docs,sheets,tasks,youtube` first.

- **youtube-playlists** -- `--max-results N` (default 50)
- **youtube-playlist-get** -- `--playlist-id ID`
- **youtube-playlist-items** -- `--playlist-id ID`, `--max-results N` (default 0 = all)
- **youtube-playlist-item-remove** -- `--playlist-id ID --video-id ID` (playlist must be owned by the account)

---

## Local store (read copy, synced on read)

A SQLite copy per account at `<EXSECAI_DATA_DIR>/MEMORY/google/<account>.db`
(override with `GOOGLE_ALL_STORE_DIR`).

- **What it holds:** Gmail headers, labels and snippets for the last 12 months, minus
  Trash and Spam. A message body is fetched the first time it is opened, then cached.
  It also holds every event of every calendar (recurring ones as series, expanded on read
  exactly as Google does, including its 730-instance cap) and every task in every list.
- **Sync on read:** every `store-*` read first runs an incremental sync if the data is
  older than `--max-age` seconds (default 60). Writes made through this CLI mark the
  store stale, so a read right after `gmail-modify` already shows the change.
- **Freshness:** every result carries `synced_at` and `synced_now`. Mail results also carry
  `coverage` (`from`, `backfill_complete`, `messages`).
- **Fail fast:** if the sync fails (for example a dead token), the read is an error with the
  usual `browser_fallback` hint; it never silently serves old data. `--offline` reads the
  stored data without syncing, on purpose.
- **Create it once per account:** `store-sync --account A --backfill`. Run it in the
  background: it takes about 3.3 minutes per 1,000 messages from the last 12 months, which
  is Google's per-user limit. It is resumable, and reads work while it runs.

**store-sync** -- `--service gmail|calendar|tasks|all` (default all), `--backfill` (create the
store, continue the mail backfill), `--rebuild` (drop that service's rows and start over).

**store-status** -- per service `synced_at`, `sync_count`, `last_error`, backfill state,
row counts, database size. No API calls.

**store-mail-recent** -- newest first. `--since 2d|12h|30m|1w|ISO`, `--label NAME|ID`,
`--unread`, `--max N` (default 50). `--after-seq N` returns only mail stored after
sequence N, oldest first; pass the previous result's `max_seq` to get exactly "what
arrived since I last looked".

**store-mail-find** -- `--text "words"` (all must match; subject, from, to, snippet, and
the bodies of opened messages; `bodies_searchable` says how many), `--from TEXT`,
`--label`, `--after`, `--before`, `--max`.

**store-mail-open** -- `--message-id ID`. Same fields as `gmail-read` plus `from_cache`.
`--offline` serves only a cached body.

**store-agenda** -- events in a window, recurring series expanded, sorted by start, same
fields as `calendar-list` plus `calendarId`/`calendarSummary`. `--from ISO` (default today
00:00 local), `--to ISO` (a date is inclusive; default from + 7 days), `--calendar
selected|all|ID` (default `selected` = the calendars shown in Google Calendar),
`--text WORD`. An instance id from here works with `calendar-update`/`calendar-delete`.
Calendars not shown in Google Calendar, holiday calendars and ICS subscriptions sync
at most every 30 minutes; each entry in `calendars` carries its own `synced_at` and `slow`.

**store-tasks** -- open tasks across all lists, due date first (no due date last).
`--list ID|all`, `--include-completed`, `--due-before ISO`. Each task carries `listId`,
`listTitle` and `webViewLink` (Google's own link to the task, `null` when Google gave none).

```bash
uv --directory "<SKILL_DIR>" run python google_cli.py store-mail-recent --account USER@gmail.com --label INBOX --since 1d
uv --directory "<SKILL_DIR>" run python google_cli.py store-mail-find --account USER@gmail.com --text "quarterly report"
uv --directory "<SKILL_DIR>" run python google_cli.py store-agenda --account USER@gmail.com --from 2026-11-01 --to 2026-11-07
uv --directory "<SKILL_DIR>" run python google_cli.py store-tasks --account USER@gmail.com --due-before 2026-11-01
```

---

## Batch Mode

Run multiple commands in one invocation. Pipe JSON lines to stdin:

```bash
echo '{"command":"gmail-search","args":{"account":"USER@gmail.com","query":"newer_than:1d"}}' | uv --directory "<SKILL_DIR>" run python google_cli.py batch
```

Multiple commands (bash):
```bash
printf '{"command":"gmail-search","args":{"account":"u@gmail.com","query":"newer_than:1d"}}\n{"command":"calendar-list","args":{"account":"u@gmail.com","time_min":"2026-03-11"}}\n' | uv --directory "<SKILL_DIR>" run python google_cli.py batch
```

Each input line is a JSON object with:
- `"command"` -- The command name (e.g., "gmail-search", "calendar-list")
- `"args"` -- Dict of arguments matching the CLI option names without the `--` prefix. Both hyphens and underscores work (e.g., `"message-id"` and `"message_id"` are equivalent). A list value repeats the flag, e.g. `"attach": ["a.pdf", "b.png"]`. For on/off flags pass `true` (e.g. `"archive": true`) or leave them out; `false` becomes `--no-<flag>`, which only `--signature`, `--reply-all`, `--quote`, `--dry-run` (gmail-draft/send) and `--show-completed` accept.

Outputs one JSON result per line.

---

## Policy Notes

- ALWAYS create drafts first for emails (use `gmail-draft`), never send directly without user approval.
- For calendar events, present details to user for confirmation before creating.
- Respect user privacy -- do not read emails without explicit instruction.
- When a task has `AllowedActions: gmail-send` or `AllowedActions: calendar-create`, then and only then may you use those commands directly. `gmail-draft-send` falls under `gmail-send`.
- Confirm with the user before `gmail-draft-delete` (permanent), `gmail-trash`, `drive-trash`, and any `gmail-modify --query` (show the `--dry-run` matches first).
- `drive-comment-reply` and `drive-share` are visible to other people; confirm the text and recipient first.

---

## Development

- Offline tests: `uv --directory "<SKILL_DIR>" run python -X utf8 -m pytest tests -q`
- Live smoke check against a real account (creates and cleans up test drafts, one inserted test message, test labels and a scratch Drive folder; nothing is sent; keeps one rich draft for a visual check): `uv --directory "<SKILL_DIR>" run python -X utf8 tests/live_smoke.py ACCOUNT REPLY_TARGET_MESSAGE_ID DOCX_PATH`
- Live store check (copies the real store into a scratch folder first; inserts one test message, archives it, then trashes it; creates, edits and deletes one 3-day test series on the primary calendar): `uv --directory "<SKILL_DIR>" run python -X utf8 tests/live_store_smoke.py ACCOUNT`
- Composition lives in `lib/compose.py` (pure, no API calls); Gmail API calls in `tools/gmail.py`; Drive in `tools/drive.py`.
- Local store: `lib/store.py` (schema, sync-on-read, locking), `lib/store_gmail.py`, `lib/store_calendar.py`, `lib/store_tasks.py`; batching and rate-limit retries in `lib/gapi.py`.
- Recurrence expansion: `lib/recurrence.py` (pure). Any change there must re-pass the live golden check against Google's own expansion: `uv --directory "<SKILL_DIR>" run python -X utf8 tests/live_calendar_golden.py ACCOUNT [DAYS]`.
