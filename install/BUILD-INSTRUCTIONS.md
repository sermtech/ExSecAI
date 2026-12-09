# ExSecAI Portable Package -- Build & Distribution Instructions

## What is this?

The `install/` folder contains everything needed to create a portable distribution of ExSecAI that friends/family can run on their own machines (Windows or macOS/Linux).

## Rebuilding the Package

After making changes to the app, rebuild the portable package:

```bash
# From project root:
bash build-package.sh       # macOS/Linux
build-package.bat           # Windows
```

This creates `install/exsecai-portable.tar.gz` (~3.7 MB) containing the full app, all skills, all agents, setup scripts -- clean of personal data and secrets.

## What to Give People

Just the one file: `install/exsecai-portable.tar.gz`

## Recipient Instructions

1. Install Node.js 18+ from https://nodejs.org (LTS)
2. Install Python 3.10+ from https://python.org
3. Extract `exsecai-portable.tar.gz`
4. Open the `exsecai-portable/` folder
5. Run `setup.bat` (Windows) or `chmod +x setup.sh && ./setup.sh` (macOS/Linux)
6. Enter Anthropic API key when prompted (get one at https://console.anthropic.com/settings/keys)
7. Start dashboard: `node scripts/dashboard/server/index.js` (or `run_dashboard.bat`)

## What the Package Includes

- Full app code (supervisor, dashboard server + client, Ralph loop engine)
- All 25 Pi skills (google-all, smart-crawler, yt-intelligence, apply-pilot, etc.)
- All 23 agent role definitions
- Task templates (TASKS-EXAMPLES/)
- Default configs (channels, settings, evaluation rules, etc.)
- Memory templates (generic SOUL.md, core.md, system-overview.md)
- Setup scripts (setup.sh + setup.bat) -- idempotent, safe to re-run
- Windows launcher scripts (run_dashboard.bat, run_supervisor.bat)

## How Dependencies Get Installed (nothing bundled, all downloaded fresh)

The package does NOT bundle any runtime dependencies. The setup script downloads everything from public registries:

### Node.js packages (via `npm install`)
- **@mariozechner/pi-ai** (^0.65.0) -- Unified LLM API with automatic model discovery and provider configuration. MIT licensed, public on npm. This is the core AI runtime that talks to Claude/Anthropic API.
- **@mariozechner/pi-coding-agent** (0.65.0) -- Coding agent CLI with read, bash, edit, write tools and session management. MIT licensed, public on npm. This powers all agent sessions (task execution, chat, live assist).
- **postinstall hook** -- `npm install` automatically runs `node scripts/patch-deps.js` which applies any needed patches to the Pi SDK packages after download. All patches are currently fixed upstream in v0.65.0+ but the infrastructure remains for future patches.
- All other npm packages (express, grammy, lancedb, playwright, etc.) are standard public packages.

### Python packages (via `uv pip install`)
- Each skill in `.pi/skills/` has its own `pyproject.toml` or `requirements.txt`
- Setup script creates a virtual environment per skill and installs from PyPI
- Skills with Python deps: google-all, outlook-all, smart-crawler, yt-intelligence, apply-pilot
- Skills with zero deps: obsidian-vault (pure Python stdlib)

### Playwright browser (via `npx playwright install chromium`)
- Downloads Chromium from Microsoft CDN
- Required for: agent-browser, apply-pilot, smart-crawler (patchright)

### uv itself (if not already installed)
- macOS/Linux: `curl -LsSf https://astral.sh/uv/install.sh | sh`
- Windows: `powershell "irm https://astral.sh/uv/install.ps1 | iex"`

### What recipients need pre-installed (NOT auto-installed)
- **Node.js 18+** -- from https://nodejs.org (setup script checks, fails with instructions if missing)
- **Python 3.10+** -- from https://python.org (setup script checks version, fails with instructions if missing)
- **Git** -- only needed if they want to receive updates via `git pull` (not needed for ZIP-based install)
- **FFmpeg** -- optional, only for video-master skill and yt-intelligence screenshot feature
- **Anthropic API key** -- required to run any AI agent (setup script prompts for this)

## What the Package Excludes (verified clean)

- .env (API keys, secrets)
- node_modules (rebuilt by setup script via npm install)
- .venv / __pycache__ (rebuilt by setup script via uv)
- .git/ history
- Personal MEMORY files (SOUL.md, core.md, contacts.csv)
- Personal task files and live-assist transcripts
- Telegram bot tokens, OAuth credentials
- LanceDB vector store (auto-created at runtime)
- Dashboard client dist/ (rebuilt by setup script via vite build)

## Post-Install (Optional for Recipients)

- Edit `MEMORY/core.md` with their profile info
- Edit `MEMORY/SOUL.md` to customize AI persona
- Setup Google: `cd .pi/skills/google-all && uv run python google_cli.py authorize --email THEIR_EMAIL`
- Setup Telegram: edit `CONFIG/channels-config.json` with their bot token
- Install FFmpeg for video/screenshot features

## Files in install/

```
install/
|-- BUILD-INSTRUCTIONS.md      # This file
|-- INSTALL.md                 # User-facing install guide
|-- .env.example               # Env var template
|-- config-defaults/           # 9 default config JSON templates
|-- memory-defaults/           # 3 default memory markdown templates
+-- exsecai-portable.tar.gz   # The distributable package (after build)
```
