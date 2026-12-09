---
name: yt-intelligence
description: >-
  Video content intelligence - fetch transcripts (YouTube API or local Whisper
  for any yt-dlp-supported site like X/Twitter, Vimeo, TikTok, Wistia/Kajabi), capture
  screenshots, generate AI summaries, build interactive watch-along HTML,
  and create PDFs. Use when processing video URLs for analysis,
  summarization, or content extraction.
---

# yt-intelligence - Video Content Intelligence

Fetch transcripts, capture screenshots, generate AI summaries, build interactive watch-along HTML, and create PDFs. Works with **YouTube** natively (transcript API) and **any other yt-dlp-supported source** (X/Twitter, Vimeo, TikTok, Reddit videos, etc.) via local Whisper transcription.

## Mode dispatch (read first)

When the user invokes `/yt-intelligence` with a leading mode word, route as follows:

| User input begins with | Mode | Run the flow in |
|---|---|---|
| `watch <URL>` or "watch this and summarize" | **watch** | [`## Watch mode`](#watch-mode) -- full HTML viewer with agent-drafted summary, auto-served |
| `read <URL>` or "read along with this" or "transcript only" | **read** | [`## Read mode`](#read-mode) -- HTML viewer, no summary, auto-served |
| `paste`, "open the paste page", "self-service" (no URL given) | **paste** | [`## Paste mode`](#paste-mode) -- launch a single page where the user pastes any URL themselves |
| URL with `--format pdf`, "summarize X", "give me a PDF of X" | **classic** | [`## Commands for Agents`](#commands-for-agents) -- existing PDF/MD/TXT flow |
| A URL from a source with a named recipe (check [`## Recipes`](#recipes) first) | **recipe** | The recipe file -- it overrides the generic flows |

**DO NOT run `yti.cmd process URL` directly when the user said "watch" or "read"** -- those modes use a two-step flow (`process --format json` -> `build-html --serve`). See dedicated sections below.

## Cross-source support (YouTube vs. X/Twitter vs. anything else)

The skill auto-detects the URL type:

- **YouTube URLs** (`youtube.com`, `youtu.be`, `youtube-nocookie.com`, `m.youtube.com`, `music.youtube.com`) use the YouTube transcript API first (free, fast, no download). With the default `--transcript-method auto`, if captions are missing, disabled, or blocked, the skill announces it and **falls back to audio download + Whisper** by itself. Passing `--transcript-method youtube_api` or `whisper` explicitly disables that chain and fails fast on the one method you named.
- **Any other yt-dlp-supported URL** (X/Twitter, Vimeo, TikTok, Reddit, etc.) uses yt-dlp to download the media, then **local Whisper** to transcribe. The downloaded media is **deleted after outputs are written** unless `--keep-media` is passed.
- **Wistia course videos** (Kajabi, Teachable, Thinkific, Podia all embed Wistia): pass the embed URL `https://fast.wistia.net/embed/iframe/<hashed_id>` -- same audio + Whisper path as X/Vimeo. The 10-char hashed id is downloadable without login; getting it off a login-gated lesson page is a smart-crawler step (see command #9 below).

What works for non-YouTube URLs:

| Command | Status |
|---|---|
| `process` | YES -- audio download + Whisper -> txt/json/md/pdf |
| `info` | YES -- yt-dlp metadata via `--dump-json` |
| `watch` mode | YES -- HTML5 `<video>` template, mp4 kept until `serve --stop` |
| `read` mode | YES -- same HTML5 template, no summary |
| `paste` mode | NO (YouTube-only) -- the in-browser paste page is YouTube-only |
| `playlist` | NO (YouTube-only) |
| `batch` | YES -- any mix of sources |
| Screenshots (`--screenshots`) | NO (YouTube-only) |

Watch-mode for non-YouTube requires `--media-type video --keep-media` on `process` so build-html can find the local mp4. The mp4 is registered with the serve registry and deleted on `yti.cmd serve --stop`.

## Skill Location

```
SKILL_DIR = C:\Users\user\.pi\agent\skills\yt-intelligence
```

That is the real directory. `C:\Users\user\.claude\skills\yt-intelligence` is a
Windows **junction** pointing at it, so both paths reach the same files and
editing either edits both. Commands below use the `.pi` path throughout.
Forward slashes work too.

All commands below use this path. Forward slashes (`C:/PROJECTS/...`) also work.

## Quick Start (Windows)

Get a transcript as plain text:

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --no-summary --format txt --output-dir "D:\work\tmp\yt-output"
```

The `yti.cmd` wrapper handles `uv`, `python -X utf8`, and the virtual environment automatically.

## Watch mode

Produces an interactive HTML viewer: embedded YouTube player, sentence-grouped synced transcript with click-to-seek, dark theme, layout toggle (side-by-side / stacked), language dropdown, search, AND an agent-drafted summary section (TL;DR + thorough sections + numbered takeaways + actionable points + clickable key timestamps). After build, a local http.server starts on port 8767-8799 and the page opens in the user's default browser.

**Why a server is required:** YouTube's IFrame Player API rejects `file://` origins (error 153), which would break sync highlight + click-to-seek. The HTML still has a graceful `file://` fallback (banner + plain iframe, sync disabled) so the file is also useful when emailed or copied to a USB stick.

**Agent flow** (4 steps):

1. **Fetch transcript JSON.**
   ```cmd
   "C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "<URL>" --no-summary --format json --output-dir "D:\work\tmp\yt-output"
   ```
   Note the JSON path printed at the end (e.g. `... - <Title>.json`).

2. **Read the JSON, draft a summary** matching the schema below. Write the summary as a single JSON object. Keep `body_html` content modest -- only `<em>`, `<strong>`, `<code>` are stylistic; the agent is responsible for not injecting raw scripts.

3. **Build and serve the HTML** by piping the summary JSON via stdin:
   ```cmd
   echo {SUMMARY_JSON_HERE} | "...\yti.cmd" build-html "<JSON_PATH>" --summary-stdin --output-dir "D:\work\tmp"
   ```
   On Windows / Git Bash, use a heredoc or write the summary to a tmp file and pass `--summary-file <path>` instead. `--summary-stdin` and `--summary-file` are mutually exclusive (stdin wins if both given).

4. **Done.** The CLI prints the HTML path, the served URL (`http://localhost:8767/<file>.html`), and the server PID. Browser opens automatically. Tell the user the URL and how to stop the server (`yti.cmd serve --stop`).

### Summary JSON schema (agent contract)

```json
{
  "tldr": "1-3 sentence summary string.",
  "sections": [
    {"heading": "Background", "body_html": "<p>The author...</p>"},
    {"heading": "The Core Finding", "body_html": "<p>...</p>"}
  ],
  "takeaways": [
    {"number": 1, "title": "You are the curriculum",
     "body_html": "<p>Your gaze, response, and ordinary movements...</p>"},
    {"number": 2, "title": "Co-regulation is biological",
     "body_html": "<p>...</p>"}
  ],
  "actions": [
    {"title": "Reserve 5 quiet minutes before the day starts.",
     "body_html": "Settle your nervous system before reactivity is forced on you."},
    {"title": "Cut one nonessential commitment this week.",
     "body_html": "Slowing down requires emptying space."}
  ],
  "timestamps": [
    {"sec": 0, "label": "0:00", "text": "Hook - the central question"},
    {"sec": 162, "label": "2:42", "text": "The science: First Thousand Days"}
  ]
}
```

All five top-level keys are optional. Keys you omit render as nothing. Empty-everywhere yields read mode automatically. Unknown keys are dropped with a warning.

### Worked watch example (YouTube URL)

```cmd
:: 1. transcript JSON
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=gk9Iv1aXULU" --no-summary --format json --output-dir "D:\work\tmp\yt-output"

:: 2. agent drafts summary, writes to TMP\yt-output\<slug>-summary.json

:: 3. build + serve
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" build-html "D:\work\tmp\yt-output\<slug>.json" --summary-file "D:\work\tmp\yt-output\<slug>-summary.json" --output-dir "D:\work\tmp"
```

### Worked watch example (X / non-YouTube URL)

Watch mode for non-YouTube sources downloads the mp4 locally and serves it via an HTML5 `<video>` element. The mp4 is **kept** while the user watches (the page references it as a relative file). `yti.cmd serve --stop` kills the server **and deletes the mp4**.

```cmd
:: 1. download video + transcribe + write JSON (mp4 stays in output dir)
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://x.com/USER/status/STATUS_ID" --no-summary --format json --media-type video --keep-media --whisper-model tiny --output-dir "D:\work\tmp\yt-output"

:: 2. agent reads the JSON, drafts a summary, writes <slug>-summary.json

:: 3. build + serve -- build-html auto-detects source_type=generic from the JSON and uses the HTML5 video template
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" build-html "<JSON_PATH>" --summary-file "<SUMMARY_JSON>" --output-dir "D:\work\tmp\yt-output"

:: 4. when the user is done, this kills the server AND removes the mp4
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" serve --stop
```

## Read mode

Same interactive HTML viewer as watch mode, but **no summary section** (just the embedded player + synced transcript). Use when the user wants to play the video while reading along, with no analytical overlay.

**Agent flow** (2 steps):

1. **Fetch transcript JSON.**
   ```cmd
   "C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "<URL>" --no-summary --format json --output-dir "D:\work\tmp\yt-output"
   ```

2. **Build and serve** (no `--summary-*` flag -> read mode automatically):
   ```cmd
   "C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" build-html "<JSON_PATH>" --output-dir "D:\work\tmp"
   ```

The CLI prints the HTML path, served URL, and PID. Browser opens.

## Paste mode

A long-running self-service page where the user pastes any YouTube URL and gets the same player + synced transcript experience as `read` mode -- without needing the agent (Claude) to fetch anything per-video. Useful when the user wants to "just have a watch-along page open" they can throw URLs at all day.

**How it differs from read mode:** read mode generates one static HTML for one specific video (CLI-driven, agent-driven). Paste mode launches a generic page backed by a small API server (`api_server.py`) that fetches transcripts on demand when the user pastes a URL into the page.

**Agent flow** (1 step):

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" paste --output-dir "D:\work\tmp"
```

That writes `paste.html` to the output dir, spawns the API server (which exposes `/api/transcript` + `/api/info` JSON endpoints alongside static file serving), and opens the page in the browser. The user can paste any URL or 11-character video ID; the page auto-loads. They can switch language via the dropdown, hit "New" to reset and load another video, and bookmark `http://localhost:<port>/paste.html#v=<ID>&lang=es` to jump straight to a video next time.

**No summary** because the agent isn't in the loop -- the page is self-service.

To stop the API server later: `yti.cmd serve --stop` (same registry as the watch/read servers).

## Download mode (offline mobile)

Get a download link for a full video so the user can save it to a phone for offline playback that survives a flaky cellular connection. Default resolution is 480p; any resolution is allowed.

```cmd
:: default 480p (self-hosted, resumable link)
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" download "<URL>" --resolution 480

:: 360p is self-hosted too -- same path, smaller file
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" download "<URL>" --resolution 360
```

**Every resolution self-hosts.** 360p, 480p, 720p, 1080p and best all take the same path: the skill downloads the streams, ffmpeg-muxes a single mp4 into `<DATA_ROOT>/DOWNLOADS/<safeslug>-<token>.mp4`, then prints a `/dl/<file>.mp4` link served by the dashboard. That link forces a save and answers HTTP Range requests, so it resumes after a signal drop, and the file appears on the dashboard `/dl` page. A matching `/dl/<file>.mp4/del` delete link is printed too. (360p used to print a temporary CDN link and download nothing, so it never reached `DOWNLOADS/` or `/dl`; that behavior now lives behind `--instant-link`.)

```
link:    http://HOST:3001/dl/<safeslug>-<token>.mp4
delete:  http://HOST:3001/dl/<safeslug>-<token>.mp4/del
size:    42.0 MB
expires: 30d
```

**Escape hatch: `--instant-link`.** Prints a temporary `googlevideo` CDN URL (via `yt-dlp --get-url -f 18`, 360p muxed video + audio) and downloads NOTHING:

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" download "<URL>" --instant-link
```

Zero storage, zero ffmpeg, no `PUBLIC_BASE_URL` needed. The link expires in ~6h, may not resume cleanly after a dropped connection, and the video never lands in `DOWNLOADS/` nor shows up on `/dl`. Use it only when the user explicitly wants a throwaway link. `--instant-link` with `--audio` exits non-zero (the instant link is a muxed video stream; there is no audio-only equivalent).

Requirements and fail-fast behavior (no fallbacks):

- **Every download needs `PUBLIC_BASE_URL`.** Set it once in `<DATA_ROOT>/.env` (e.g. `http://myhost.example.org:3001`) or pass `--public-base-url`. Unset -> the command exits non-zero with a clear message. (Only `--instant-link` skips this.)
- **Every download needs ffmpeg** on PATH (already a skill dep for screenshots). Missing -> hard error. (Only `--instant-link` skips this.)
- `--cookies-from-browser chrome` is optional, off by default; only needed for age/member-gated videos.
- Files in `DOWNLOADS/` are retained 30 days, then auto-deleted by the dashboard sweep -- or removed instantly via the printed delete link.

## Native audio for music work

For stem separation or any listening use, download the audio exactly as YouTube delivers it:

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" download "<URL>" --audio --native
```

It requests the best audio-only stream (Opus first), keeps the container (`.webm`), and prints the real `stream:` line (codec, bitrate, sample rate) read with ffprobe. Measured 2026-11-08: `opus, 135 kbps, 48000 Hz` (itag 251). Regular YouTube tops out there; there is no 320 kbps. Plain `--audio` re-encodes to MP3 and can only add loss; its source streams (233/234) are AAC at about 51 kbps, so use `--native` for anything but transcription. A refused stream (for example HTTP 403) fails loudly; there is no fallback to another format. Same requirements as above (`PUBLIC_BASE_URL`, ffmpeg). Not wired into `process --keep-media`.

## Server lifecycle

`build-html --serve` is the default. To manage running servers:

```cmd
:: list active servers
"...\yti.cmd" serve --list

:: stop all yt-intelligence servers
"...\yti.cmd" serve --stop

:: re-serve an existing HTML (e.g., from a prior run)
"...\yti.cmd" serve "D:\work\tmp\<file>.html"
```

The PID/port registry lives at `%TEMP%\yt-intelligence-servers.json`. Concurrent watches across different videos pick different ports automatically.

## Watch / read anti-patterns

- **Running `yti.cmd process URL --format pdf` when user said "watch"** -> wrong format, no sync. Use `process --format json` then `build-html --serve`.
- **Embedding the user's summary as raw HTML in the page** -> use the JSON schema and pass via `--summary-stdin` / `--summary-file`. Template renders cards from the JSON.
- **Skipping `--serve`** -> user opens the file via Windows Explorer and gets YouTube error 153 ("video player configuration error"). The fallback banner explains it but the sync features stay off.
- **Mixing `--summary-stdin` AND `--summary-file`** -> stdin wins. Pick one.
- **Re-running for the same video** -> overwrites the prior HTML at the same path. Harmless if the prior page is loaded -- a refresh shows the new one. The server keeps serving the same path.
- **Passing `--transcript-method youtube_api` with a non-YouTube URL** -> hard error. youtube_api only knows YouTube. Use the default (`auto`) or `--transcript-method whisper`.
- **Running watch flow for X without `--media-type video --keep-media`** -> classic-mode flow downloads audio only and deletes it after the JSON is written, so `build-html` cannot find an mp4 to serve. For X watch flows always pass both flags on `process`.
- **Forgetting `serve --stop`** -> the mp4 for non-YouTube watch sessions stays on disk indefinitely. The stop command kills the server AND deletes registered media files.

## Commands for Agents

Pick the command that matches your goal. Replace VIDEO_ID with the actual video ID.

### 1. Get transcript only (most common)

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --no-summary --format txt --output-dir "D:\work\tmp\yt-output"
```

Use `--format json` instead of `--format txt` if you need structured data with timestamps.

### 2. Get video info (title, duration, channel)

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" info "https://www.youtube.com/watch?v=VIDEO_ID"
```

### 3. Get transcript as JSON (for parsing)

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --no-summary --format json --output-dir "D:\work\tmp\yt-output"
```

### 4. Get transcript + AI summary (requires AI endpoint)

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --ai-url http://localhost:1234/v1 --format pdf --output-dir "D:\work\tmp\yt-output"
```

For OpenRouter:
```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --ai-url https://openrouter.ai/api/v1 --ai-key YOUR_KEY --ai-model anthropic/claude-3-haiku --format pdf --output-dir "D:\work\tmp\yt-output"
```

### 5. Get transcript with screenshots

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --screenshots --screenshot-interval 60 --no-summary --format pdf --output-dir "D:\work\tmp\yt-output"
```

Requires `ffmpeg` on PATH.

### 6. Process a playlist (YouTube only)

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" playlist "https://www.youtube.com/playlist?list=PLAYLIST_ID" --video-limit 5 --no-summary --format md --output-dir "D:\work\tmp\yt-output"
```

### 7. All formats at once

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://www.youtube.com/watch?v=VIDEO_ID" --no-summary --format all --output-dir "D:\work\tmp\yt-output"
```

### 8. Transcribe an X / Twitter (or other yt-dlp) video

```cmd
:: Classic flow: audio download + Whisper -> JSON. Audio is deleted after.
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://x.com/USER/status/STATUS_ID" --no-summary --format json --whisper-model tiny --output-dir "D:\work\tmp\yt-output"

:: Keep the audio file for later reuse:
"...\yti.cmd" process "<URL>" --no-summary --format json --keep-media --whisper-model tiny --output-dir "<dir>"

:: Get an mp4 (e.g. to keep for offline viewing or later watch-mode build):
"...\yti.cmd" process "<URL>" --no-summary --format json --media-type video --keep-media --whisper-model tiny --output-dir "<dir>"
```

Defaults: `--transcript-method auto` picks `youtube_api` for YouTube and `whisper` for non-YouTube. `--media-type` defaults to `auto` (= `audio` for non-YouTube). Downloaded media is deleted unless `--keep-media` is passed (watch mode forces it automatically when `--media-type video`).

### 9. Transcribe a Wistia course video (Kajabi / Teachable / Thinkific / Podia)

Wistia is yt-dlp-supported, so once you have the 10-char hashed id, the embed URL
flows straight through `process` (audio download + local Whisper -> transcript).
Verified 2026-05-29 against a paid Kajabi course (id `abcdefghij`).

```cmd
:: hashed id "abcdefghij" -> embed URL -> transcript .txt
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" process "https://fast.wistia.net/embed/iframe/abcdefghij" --no-summary --format txt --whisper-model base --output-dir "D:\work\tmp\yt-output"
```

**Finding the id on a LOGIN-GATED course page:** use the `smart-crawler` skill,
Scenario M (`/headed/scrape` through your real Chrome, then regex
`wistia_async_([a-z0-9]{10})` over the returned HTML). The id is public to
download once you know it -- auth is only needed to read the gated lesson page.

Note: smart-crawler's real directory is the `.pi` global skills root
(`C:\Users\user\.pi\agent\skills\smart-crawler\`), and `.claude\skills\smart-crawler`
is a junction to it -- so either path works, they are the same files.
Its Scenario L + `headed_chrome` channel scrapes the logged-in lesson page
through the user's real Chrome (real cookies), then Scenario M does the
extract-id -> yt-dlp step. That is the preferred path.

**Alternative when you already have a logged-in Chrome tab via the
claude-in-chrome MCP:** harvest ids in-page without navigating page-by-page.
From a same-origin lesson tab, `fetch(lessonUrl, {credentials:'include'})`
carries the auth cookies, so an in-page async loop can pull every lesson's HTML
and regex out the id. Verified 2026-05-29 harvesting 229 lessons of a Kajabi
course this way (224 had video, 5 were genuinely text-only -> match returns
none, status 200). Gotchas learned that run:
- Kajabi rate-limits burst fetches: concurrency 5-6 over 229 pages made the last
  ~29 return HTTP 429. Re-fetch only the 429s one-at-a-time with a ~1.2s gap
  (3s backoff + one retry on a repeat 429). Better: cap concurrency low up front.
- Don't rely on a localhost helper server to shuttle results to/from the page
  (firewall blocked 127.0.0.1 here); inject/read data directly in the page.
- yt-dlp's default format may pick 720p even though renditions up to 4K exist;
  pass an explicit `-f` for best quality. (See smart-crawler Scenario M.)

**If the embed URL returns 403** (domain-restricted Wistia), download it first with
raw yt-dlp plus a Referer header (`--add-header "Referer: https://SCHOOL.mykajabi.com/"`,
see smart-crawler Scenario M), then transcribe the local audio file with the
`transcribe` skill.

### 10. Transcribe many videos at once (`batch`)

```cmd
"C:\Users\user\.pi\agent\skills\yt-intelligence\yti.cmd" batch "<URL1>" "<URL2>" "<URL3>" --whisper-model small --no-summary --format txt --output-dir "<dir>"

:: or one URL per line in a file (# comments allowed)
"...\yti.cmd" batch --urls-file urls.txt --whisper-model small --no-summary --format txt --output-dir "<dir>"
```

Runs 3 videos at a time (`BATCH_WORKERS`): downloads overlap the GPU
transcription. `playlist` uses the same runner. Both default to the AUDIO
route (`--transcript-method whisper`), not captions: caption fetches are spaced
120 s apart, while GPU Whisper does a 20-min video in about 40 s. Pass
`--transcript-method auto` to try captions first anyway. `process` keeps
`auto`. The Whisper model loads once and is freed once the whole batch ends
(`release_models`). A failing video is reported (`FAILED <url>`) and the rest
continue; the command exits 1 if any video failed. Measured 2026-10-10: three
videos (3, 3 and 6 min) in 80 s at 2 workers, versus 142 s before.

## Alternative Invocation (cross-platform)

If `yti.cmd` is not available, use `uv` directly:

```cmd
uv --directory "C:\Users\user\.pi\agent\skills\yt-intelligence" run python -X utf8 scripts/transcriptai.py process "https://www.youtube.com/watch?v=VIDEO_ID" --no-summary --format txt --output-dir "D:\work\tmp\yt-output"
```

## Common Options

| Option | Default | Description |
|--------|---------|-------------|
| `--output-dir DIR` | `./output` | Where to save files. Always set this explicitly. |
| `--format FMT` | `pdf` | Output format: `pdf`, `md`, `txt`, `json`, `all` |
| `--no-summary` | off | Skip AI summary (use when you will summarize yourself) |
| `--transcript-method M` | `auto` | `auto` (YT: captions, then Whisper on failure; other: whisper), `youtube_api`, or `whisper`. The explicit values never fall back. |
| `--cookies-from-browser B` | none | Pull cookies from a browser (e.g. `chrome`) for age- or member-gated videos. Applies to every yt-dlp download. |
| `--whisper-model M` | `base` | `tiny`, `base`, `small`, `medium`, `large-v3`, `large-v3-turbo` |
| `--media-type T` | `auto` | For non-YouTube: `audio` (default), `video` (mp4 for watch mode), `auto` |
| `--keep-media` | off | Keep downloaded audio/video instead of deleting after outputs are written |
| `--screenshots` | off | Capture video screenshots (YouTube only, requires ffmpeg) |
| `--screenshot-interval N` | `30` | Seconds between screenshots |
| `--language LANG` | `en` | Transcript language code |

## Output Formats

- **txt** -- Plain text with timestamps. Best for AI agents to read and summarize.
- **json** -- Structured data with timestamp segments and metadata. Best for parsing.
- **md** -- Markdown with clickable timestamp links. Good for notes.
- **pdf** -- Professional two-column layout with clickable links and optional screenshots.

## Agent Tips

1. **You can summarize transcripts yourself.** Use `--no-summary --format txt` to get the raw transcript, then summarize it with your own capabilities. This avoids needing an external AI API.

2. **Always set `--output-dir`** to a location outside the skill directory (e.g., `D:\work\tmp\yt-output`). Do NOT use the default `./output` inside the skill directory.

3. **Use `--format json`** if you need to parse timestamps programmatically.

4. **Check the output directory** after processing to find the generated files.

## Troubleshooting

### setuptools build error ("Multiple top-level packages discovered")

This happens if `output/` or other directories exist inside the skill folder. The `pyproject.toml` has `[tool.setuptools] packages = []` to prevent this. If the error returns, delete any stale `output/` folder inside the skill directory.

### No transcript available

With the default `--transcript-method auto` this is handled for you: the skill
prints `No captions: ...` and switches to audio + Whisper. That fallback needs
the whisper extra (`uv --directory "C:\Users\user\.pi\agent\skills\yt-intelligence" pip install "yt-intelligence[whisper]"`);
without it the run stops and names both failures.

### YouTube caption fetches are spaced 120 s apart

Applies ONLY to direct caption fetches from YouTube (`youtube_api.py`). Audio
and video downloads are not spaced -- they keep only yt-dlp's own short
`--sleep-interval 2-4`, which tested enough: 18 YouTube audio downloads, 3 at
a time over 100 s (2026-10-10), hit no 403 or bot check. The 2 failures were
"Requested format is not available" on videos that offer no audio-only
stream, and they failed the same way when retried alone.

Every caption fetch (process, playlist, batch, paste mode) starts at least
120 s after the previous one, because back-to-back fetches get the IP blocked
(it was blocked on 2026-10-10). Once YouTube answers "blocked", captions are
skipped for 60 min: every fetch fails at once with `YouTube captions blocked
until HH:MM`, so `auto` goes straight to audio + Whisper with no wait. A fetch
already waiting for its slot re-checks every 5 s, so a block hit by another
worker cancels it. Both the slot and the block live in
`%TEMP%\yt-intelligence-youtube-state.json` under a file lock, so they hold
ACROSS processes (three simultaneous runs measured waits of 0, 120 and 240 s).
Delete that file to retry captions sooner. `--request-delay` does not affect
caption fetches. Paste mode can sit up to 120 s on a load for the same reason.

### Whisper is slow / does it use the GPU?

**Whisper runs on the GPU by default** (verified 2026-10-10, GTX 1080 Ti):
the 19:47 test video transcribed in 45 s with `small` on CUDA (`int8_float32`)
versus about 11 min on int8 CPU, and 68 s end to end including the download.
`--whisper-device auto` (the default) picks CUDA when ctranslate2 enumerates a
device AND the cuBLAS runtime loads; otherwise it logs that and uses CPU.

cuBLAS comes from the `nvidia-cublas-cu12==12.6.*` wheel in the `whisper`
extra (Windows only), NOT a system CUDA install. The system toolkit here is
CUDA 13, which dropped Pascal. ctranslate2 never searches the wheel's
`site-packages/nvidia/cublas/bin`, so `whisper_provider._load_pip_cublas()`
loads both DLLs by full path before the model starts. cuDNN 9 ships inside the
ctranslate2 wheel. If a rebuilt venv logs "cuBLAS runtime will not load",
restore the wheel with
`uv --directory "C:\Users\user\.pi\agent\skills\yt-intelligence" sync --inexact --extra whisper`.

The GPU's 11 GB is shared with ComfyUI and llama-swap; with a big model
loaded there, Whisper can run out of VRAM. Pass `--whisper-device cpu` then.
`--whisper-device cuda` bypasses the probe and fails loudly instead. Compute
type is chosen from what ctranslate2 supports -- Pascal reports no float16.

One model is loaded per process and shared by every video in a batch, and
the GPU takes ONE transcription at a time: two at once measured only 5%
faster (71.3 s for two 19:47 files vs 37.4 s for one). faster-whisper's
`BatchedInferencePipeline` is deliberately NOT used: it ran in 14.2 s but
dropped a 42-word passage of real speech at every setting tried, and with
segment timestamps on it was no faster (37.6 s).

GPU runs used to exit 127 ("Fatal Python error: Aborted") AFTER writing every
output, but only on audio hard enough to trigger Whisper's temperature
fallback: destroying a CUDA model after GPU sampling aborts in ctranslate2
4.7.1. `whisper_provider._never_destroy()` keeps the model object alive until the
process ends. To free memory earlier, `release_models()` UNLOADS it (weights
leave the GPU, exit stays 0; 288 of 470 MB measured, the rest is the CUDA
context) -- never `del` it or clear it any other way. All model work (load,
transcribe, release) runs on ONE thread, `_GPU_THREAD`: unloading from a
different thread than the one that transcribed brought the exit-127 abort
back (measured A/B 2026-10-10).

**Budget CPU transcription realistically.** A 68-minute recording with
`--whisper-model small` on int8 CPU ran past 38 minutes without finishing.

Downloaded audio is kept at `%TEMP%\whisper_<random>\<video_id>.mp3` until the
run ends. If a transcription dies, that file usually survives — transcribe it
directly instead of re-downloading.

### "HTTP Error 403: Forbidden" on any download

An out-of-date yt-dlp. YouTube's anti-bot checks move constantly, and a stale
copy fails with a bare 403 that reads like a network or auth problem. Downloads
now assert a version floor (`MIN_YTDLP_VERSION` in `scripts/media_source.py`)
and tell you how to fix it. Upgrade with:

```cmd
uv --directory "C:\Users\user\.pi\agent\skills\yt-intelligence" pip install --upgrade yt-dlp
```

Measured 2026-09-19 on one URL inside the same minute: 2026.03.03 returned 403
on every download, 2026.07.04 succeeded. Set `YTI_YTDLP` to an absolute path to
force a specific binary (useful when a newer yt-dlp lives outside the venv).
Cheap metadata reads deliberately skip the floor, so an older copy can still
fetch titles and captions.

### ffmpeg not found (for screenshots)

Install ffmpeg and ensure it is on your system PATH. On Windows, download from ffmpeg.org and add the `bin` folder to PATH.

## Advanced Options

| Option | Default | Description |
|--------|---------|-------------|
| `--content TYPE` | `both` | Content type: `both`, `transcript`, `summary` |
| `--transcript-method` | `youtube_api` | Transcript source: `youtube_api` or `whisper` |
| `--whisper-model` | `base` | Whisper model: `tiny`, `base`, `small`, `medium`, `large` |
| `--ai-url URL` | none | OpenAI-compatible API base URL |
| `--ai-model MODEL` | auto | AI model name |
| `--ai-key KEY` | none | API key for AI service |
| `--ai-prompt FILE` | built-in | Path to a custom prompt file |

## System Requirements

- `uv` -- Python package manager (handles venv and deps automatically)
- `ffmpeg` -- Only needed for `--screenshots` (must be on PATH)
- `yt-dlp` -- Installed automatically by uv, and it must stay current: downloads
  require at least `MIN_YTDLP_VERSION` (`scripts/media_source.py`). Override the
  binary with the `YTI_YTDLP` environment variable.
- `deno` -- Needed by recent yt-dlp for YouTube's JavaScript challenge. Without
  it, downloads can still 403 on a perfectly current yt-dlp.

## Architecture

```
yt-intelligence/
  SKILL.md                    # This file
  pyproject.toml              # Dependencies (managed by uv)
  yti.cmd                     # Windows wrapper (preferred)
  yti                         # Bash wrapper
  scripts/
    transcriptai.py           # Main CLI entry point
    transcript_providers/
      __init__.py             # Factory + re-exports
      base.py                 # ABC, dataclasses
      youtube_api.py          # YouTube API provider
      whisper_provider.py     # Whisper local provider
    screenshot.py             # yt-dlp + ffmpeg
    ai_summary.py             # OpenAI-compatible API client
    pdf_generator.py          # ReportLab PDF generation
    html_generator.py         # Interactive HTML viewer (watch / read)
    server_manager.py         # Detached http.server / api_server lifecycle
    api_server.py             # Stdlib HTTPServer with /api/transcript for paste mode
    youtube_utils.py          # URL parsing, metadata
    filename_utils.py         # Safe filename generation
    slice_transcript.py       # Cut a timestamped transcript between two times
    unicode_utils.py          # Windows/Unicode handling
  templates/
    default_prompt.txt        # Default AI prompt
    watch_template.html       # Interactive HTML skeleton (watch / read)
    paste_template.html       # Self-service paste-a-link page (paste mode)
```

All yt-dlp subprocesses resolve their binary through `media_source.ytdlp_bin()`
(no version requirement, for cheap metadata) or `require_current_ytdlp()`
(asserts `MIN_YTDLP_VERSION`, for anything that downloads). Never spawn a bare
`"yt-dlp"` string -- that is what let a stale copy inside the venv shadow a
working one on PATH and 403 every download.

## Recipes

Named, repeatable procedures for sources processed more than once. Read the
recipe file before improvising -- each one records the boundaries, cue phrases
and output conventions learned on a real run.

| Recipe | Use when |
|---|---|
| (none shipped) | Add a recipe file under `recipes/` for a source you process more than once. |

### Cutting one portion out of a long recording

`scripts/slice_transcript.py` slices a timestamped transcript between two times.
Use it rather than hand-rolling a grep: the timestamp format **changes at one
hour** (`[38:59]` before, `[1:04:52]` after), and a pattern that assumes one form
silently matches nothing.

```cmd
"...\.venv\Scripts\python.exe" -X utf8 scripts\slice_transcript.py "<transcript>" --from 38:59 --to 1:04:52 --output "<out.md>"
```

It reports `N lines, [first] to [last]` on stderr so a wrong boundary shows up
immediately instead of as a truncated result later.
