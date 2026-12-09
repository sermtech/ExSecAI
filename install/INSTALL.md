# ExSecAI Installation Guide

AI Executive Secretary -- agent orchestration platform with web dashboard, multi-agent collaboration, persistent memory, and channel integrations.

## Prerequisites

| Requirement | Minimum | Install |
|-------------|---------|---------|
| **Node.js** | 18+ | https://nodejs.org (LTS) |
| **Python** | 3.10+ | https://python.org |
| **Git** | any | https://git-scm.com |

Optional:
- **FFmpeg** -- for video creation and YouTube screenshot features
  - macOS: `brew install ffmpeg`
  - Windows: `choco install ffmpeg` or download from https://ffmpeg.org
- **uv** -- Python package manager (auto-installed by setup script if missing)

## Quick Setup

### Windows

```cmd
git clone <repo-url> exsecai
cd exsecai
setup.bat
```

### macOS / Linux

```bash
git clone <repo-url> exsecai
cd exsecai
chmod +x setup.sh
./setup.sh
```

The setup script will:
1. Check prerequisites (Node.js 18+, Python 3.10+, Git)
2. Install uv if missing
3. Install all Node.js dependencies and build the dashboard
4. Prompt for your Anthropic API key
5. Create directory structure and default config files
6. Set up Python skills (google-all, outlook-all, smart-crawler, yt-intelligence, apply-pilot)
7. Install Playwright/Chromium for browser automation

## Starting the App

### Dashboard (Web UI)

```bash
node scripts/dashboard/server/index.js
# or on Windows:
run_dashboard.bat
```

Open http://localhost:3001 in your browser.

### Supervisor (Task Runner)

```bash
node scripts/supervisor.js
# or on Windows:
run_supervisor.bat
```

The supervisor scans `TASKS/` for pending tasks and executes them via AI agents.

## Post-Install Configuration

### 1. Personalize Your Profile

Edit these files to customize ExSecAI for you:

- **MEMORY/core.md** -- Your name, email, timezone, preferences, priorities
- **MEMORY/SOUL.md** -- AI persona tone and boundaries (optional)

### 2. Get an Anthropic API Key

1. Go to https://console.anthropic.com/settings/keys
2. Create a new API key
3. Add it to `.env`: `ANTHROPIC_API_KEY=sk-ant-...`

### 3. Set Up Telegram Bot (Optional)

1. Message @BotFather on Telegram
2. Send `/newbot` and follow the prompts to get a bot token
3. Edit `CONFIG/channels-config.json`:
   - Set `telegram.enabled` to `true`
   - Set `telegram.bot_token` to your token
   - Add your Telegram user ID to `telegram.allowed_user_ids`
   - (Find your ID by messaging @userinfobot on Telegram)

### 4. Set Up Google Workspace (Optional)

For Gmail, Calendar, Drive, Docs, Sheets integration:

1. Create OAuth credentials in Google Cloud Console
2. Download the client secret JSON
3. Place it at `~/.google_workspace_mcp/client_secret.json`
4. Authorize:
   ```bash
   cd .pi/skills/google-all
   uv run python google_cli.py authorize --email your@gmail.com
   ```

### 5. Set Up Microsoft Outlook (Optional)

For Outlook Mail and Calendar:

1. Register an app in Azure AD
2. Store client secret at `~/.outlook_workspace_mcp/client_secret.json`
3. Authorize:
   ```bash
   cd .pi/skills/outlook-all
   uv run python -X utf8 outlook_cli.py authorize --email your@outlook.com
   ```

Note: Organizational accounts may require IT admin consent.

### 6. WhatsApp (Optional)

1. Edit `CONFIG/channels-config.json`: set `whatsapp.enabled` to `true`
2. Restart the dashboard server
3. Scan the QR code that appears in the terminal

## What's Included

### Core Platform
- Task orchestration with priority queue and evaluation
- Multi-agent collaboration (councils, hierarchical planning)
- Persistent memory system (LanceDB vector search + markdown)
- Knowledge graph with LLM enrichment
- Self-evolution (learning from task reflections)
- Cost tracking and budget enforcement
- Real-time dashboard with 15 pages

### Skills (Python CLIs)
- **google-all** -- Gmail, Calendar, Drive, Docs, Sheets, Tasks
- **outlook-all** -- Microsoft Outlook mail and calendar
- **smart-crawler** -- Web content extraction server
- **yt-intelligence** -- YouTube transcripts, summaries, screenshots
- **apply-pilot** -- Job application pipeline
- **obsidian-vault** -- Obsidian vault filesystem access
- **excel-master** -- Excel spreadsheet creation
- **word-master** -- Word document creation
- **pdf-master** -- PDF creation and manipulation
- **pptx-master** -- PowerPoint presentations
- **research-master** -- Multi-source research
- **article-writer** -- SEO article writing
- **presentation-designer** -- HTML/Reveal.js presentations
- **presentation-master** -- Google Slides via API

### Channels
- **Telegram** -- Bot with TTS support
- **WhatsApp** -- Via Baileys library
- **Web Chat** -- Built into dashboard

### Automation
- **Ralph Loops** -- Autonomous coding agent (PRD, Mission, Evolve modes)
- **Scheduler** -- Cron-based recurring tasks
- **Workflows** -- Multi-phase orchestration
- **Councils** -- Multi-agent deliberation

## Updating

```bash
git pull
npm install
cd scripts/dashboard/client && npm install && npx vite build
cd ../../../
```

The setup script is idempotent -- you can re-run it after updates to pick up any new config defaults.

## Troubleshooting

### "Cannot find module" errors
Run `npm install` in the project root. If the error is in the client, also run `npm install` in `scripts/dashboard/client/`.

### Python encoding errors on Windows
The setup script sets `PYTHONIOENCODING=utf-8`. If you still see encoding issues, add to your environment:
```cmd
set PYTHONIOENCODING=utf-8
```
Or run Python with: `python -X utf8 script.py`

### Playwright browser not found
```bash
npx playwright install chromium
```

### Dashboard won't start
- Check that port 3001 is not in use: `netstat -an | grep 3001`
- Verify `.env` exists and has `ANTHROPIC_API_KEY` set
- Check `CONFIG/` has all required JSON files (re-run setup script to regenerate)

### Skills fail to install
Each skill can be installed independently:
```bash
cd .pi/skills/<skill-name>
uv venv
uv pip install -e .   # or: uv pip install -r requirements.txt
```

### Cost budget exceeded
Edit `CONFIG/advanced-settings.json`:
- Increase `daily_cost_budget_usd`
- Or set `daily_cost_budget_enabled` to `false`

## Architecture Overview

```
Browser (React SPA)  <-->  Dashboard Server (Express + WebSocket, port 3001)
                                |
                    +-----------+-----------+
                    |           |           |
              Supervisor    Channels    Ralph Loops
              (task exec)  (Telegram,   (autonomous
                           WhatsApp)     coding)
                    |           |           |
                    +-----------+-----------+
                                |
                         Pi SDK Sessions
                         (Claude API)
                                |
                    +-----------+-----------+
                    |           |           |
                 Skills      Memory     Knowledge
                (Python     (MEMORY/    Graph
                 CLIs)      LanceDB)   (graphology)
```
