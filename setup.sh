#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# ExSecAI Setup Script -- macOS / Linux
# One-command installer: ./setup.sh
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

info()  { echo -e "${GREEN}[OK]${NC} $1"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
fail()  { echo -e "${RED}[FAIL]${NC} $1"; exit 1; }
step()  { echo -e "\n${GREEN}==>${NC} $1"; }

echo "============================================"
echo "  ExSecAI Setup"
echo "  AI Executive Secretary Platform"
echo "============================================"
echo ""

# ------------------------------------------------------------------------------
# Step 1: Prerequisites Check
# ------------------------------------------------------------------------------
step "Checking prerequisites..."

# Node.js >= 18
if command -v node &>/dev/null; then
    NODE_VER=$(node -v | sed 's/v//' | cut -d. -f1)
    if [ "$NODE_VER" -ge 18 ]; then
        info "Node.js $(node -v) found"
    else
        fail "Node.js 18+ required (found $(node -v)). Install: brew install node (macOS) or see https://nodejs.org"
    fi
else
    fail "Node.js not found. Install: brew install node (macOS) or see https://nodejs.org"
fi

# Python >= 3.10
if command -v python3 &>/dev/null; then
    PY_VER=$(python3 -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')")
    PY_MAJOR=$(echo "$PY_VER" | cut -d. -f1)
    PY_MINOR=$(echo "$PY_VER" | cut -d. -f2)
    if [ "$PY_MAJOR" -ge 3 ] && [ "$PY_MINOR" -ge 10 ]; then
        info "Python $PY_VER found"
    else
        fail "Python 3.10+ required (found $PY_VER). Install: brew install python@3.12 (macOS) or see https://python.org"
    fi
else
    fail "Python 3 not found. Install: brew install python@3.12 (macOS) or see https://python.org"
fi

# Git
if command -v git &>/dev/null; then
    info "Git $(git --version | awk '{print $3}') found"
else
    fail "Git not found. Install: brew install git (macOS) or apt install git (Linux)"
fi

# ------------------------------------------------------------------------------
# Step 2: Install uv (Python package manager)
# ------------------------------------------------------------------------------
step "Checking uv package manager..."

if command -v uv &>/dev/null; then
    info "uv $(uv --version 2>/dev/null || echo 'installed') found"
else
    warn "uv not found -- installing..."
    curl -LsSf https://astral.sh/uv/install.sh | sh
    # Source the updated PATH
    export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
    if command -v uv &>/dev/null; then
        info "uv installed successfully"
    else
        fail "uv installation failed. Install manually: https://docs.astral.sh/uv/getting-started/installation/"
    fi
fi

# ------------------------------------------------------------------------------
# Step 3: Node.js Dependencies
# ------------------------------------------------------------------------------
step "Installing Node.js dependencies (root)..."
npm install
info "Root dependencies installed"

step "Installing dashboard client dependencies..."
cd scripts/dashboard/client
npm install
info "Client dependencies installed"

step "Building dashboard client..."
npx tsc -b && npx vite build
info "Dashboard client built"
cd "$SCRIPT_DIR"

# ------------------------------------------------------------------------------
# Step 4: Environment File
# ------------------------------------------------------------------------------
step "Setting up environment file..."

if [ -f .env ]; then
    info ".env already exists -- skipping"
else
    echo ""
    echo "  ExSecAI requires an Anthropic API key to run AI agents."
    echo "  Get one at: https://console.anthropic.com/settings/keys"
    echo ""
    read -rp "  Enter your ANTHROPIC_API_KEY (or press Enter to skip): " API_KEY

    cp install/.env.example .env
    if [ -n "$API_KEY" ]; then
        sed -i.bak "s/your-anthropic-api-key-here/$API_KEY/" .env && rm -f .env.bak
        info "API key saved to .env"
    else
        warn "No API key entered. Edit .env later with your ANTHROPIC_API_KEY"
    fi
fi

# ------------------------------------------------------------------------------
# Step 5: Directory Scaffold
# ------------------------------------------------------------------------------
step "Creating directory structure..."

mkdir -p TASKS/GENERAL TASKS/Work TASKS/Personal TASKS/SELF
mkdir -p MEMORY/daily MEMORY/knowledge MEMORY/knowledge/personal MEMORY/locks MEMORY/announcements
mkdir -p RALPH LIVE-ASSIST-SESSIONS TMP CONFIG/ralph-loops
mkdir -p PLANS COUNCILS WORKFLOWS

# Create .gitkeep for empty dirs
touch TMP/.gitkeep 2>/dev/null || true

info "Directory structure created"

# ------------------------------------------------------------------------------
# Step 6: Default Configuration Files
# ------------------------------------------------------------------------------
step "Setting up configuration files..."

DEFAULTS_DIR="install/config-defaults"
CONFIG_FILES=(
    "channels-config"
    "advanced-settings"
    "projects-config"
    "scheduler-config"
    "evaluation-rules"
    "summarization-rules"
    "hooks-config"
    "installed-skills"
    "skill-registry"
)

for cfg in "${CONFIG_FILES[@]}"; do
    if [ ! -f "CONFIG/${cfg}.json" ]; then
        if [ -f "${DEFAULTS_DIR}/${cfg}.default.json" ]; then
            cp "${DEFAULTS_DIR}/${cfg}.default.json" "CONFIG/${cfg}.json"
            info "Created CONFIG/${cfg}.json"
        fi
    else
        info "CONFIG/${cfg}.json already exists -- skipping"
    fi
done

# ------------------------------------------------------------------------------
# Step 7: Memory Templates
# ------------------------------------------------------------------------------
step "Setting up memory files..."

MEMORY_FILES=("SOUL" "core" "system-overview")
for mem in "${MEMORY_FILES[@]}"; do
    if [ ! -f "MEMORY/${mem}.md" ]; then
        if [ -f "install/memory-defaults/${mem}.default.md" ]; then
            cp "install/memory-defaults/${mem}.default.md" "MEMORY/${mem}.md"
            info "Created MEMORY/${mem}.md"
        fi
    else
        info "MEMORY/${mem}.md already exists -- skipping"
    fi
done

# Create empty learnings if missing
mkdir -p MEMORY/knowledge/personal
if [ ! -f "MEMORY/knowledge/personal/learnings.md" ]; then
    echo "# Personal Learnings" > "MEMORY/knowledge/personal/learnings.md"
    info "Created MEMORY/knowledge/personal/learnings.md"
fi

# Create empty contacts if missing
if [ ! -f "MEMORY/contacts.csv" ]; then
    echo "name,email,phone,role,organization,notes" > "MEMORY/contacts.csv"
    info "Created MEMORY/contacts.csv"
fi

# ------------------------------------------------------------------------------
# Step 7b: Install Pi Extensions to agent directory
# ------------------------------------------------------------------------------
step "Installing Pi SDK extensions..."

PI_AGENT_DIR="$HOME/.pi/agent"
EXTENSIONS_SRC=".pi/extensions"

if [ -d "$EXTENSIONS_SRC" ] && [ -n "$(ls -A "$EXTENSIONS_SRC" 2>/dev/null)" ]; then
    mkdir -p "$PI_AGENT_DIR/extensions"
    for ext_dir in "$EXTENSIONS_SRC"/*/; do
        ext_name=$(basename "$ext_dir")
        dest="$PI_AGENT_DIR/extensions/$ext_name"
        if [ ! -d "$dest" ]; then
            cp -r "$ext_dir" "$dest"
            info "Installed extension: $ext_name"
        else
            info "Extension already installed: $ext_name -- skipping"
        fi
    done
else
    info "No extensions to install"
fi

# ------------------------------------------------------------------------------
# Step 8: Python Skill Setup (Tier 1 -- .pi/skills/)
# ------------------------------------------------------------------------------
step "Setting up Python skills..."

PYTHON_SKILLS_PYPROJECT=(
    "google-all"
    "outlook-all"
    "yt-intelligence"
    "apply-pilot"
)

for skill in "${PYTHON_SKILLS_PYPROJECT[@]}"; do
    SKILL_DIR=".pi/skills/${skill}"
    if [ -d "$SKILL_DIR" ] && [ -f "${SKILL_DIR}/pyproject.toml" ]; then
        echo "  Setting up ${skill}..."
        (cd "$SKILL_DIR" && uv venv --quiet 2>/dev/null && uv pip install -e . --quiet 2>/dev/null) && \
            info "${skill} installed" || \
            warn "${skill} setup failed -- you can install it later manually"
    fi
done

# smart-crawler uses requirements.txt
if [ -d ".pi/skills/smart-crawler" ] && [ -f ".pi/skills/smart-crawler/requirements.txt" ]; then
    echo "  Setting up smart-crawler..."
    (cd .pi/skills/smart-crawler && uv venv --quiet 2>/dev/null && uv pip install -r requirements.txt --quiet 2>/dev/null) && \
        info "smart-crawler installed" || \
        warn "smart-crawler setup failed -- you can install it later manually"
fi

# obsidian-vault has zero deps, skip
info "obsidian-vault -- zero dependencies, ready to use"

# ------------------------------------------------------------------------------
# Step 9: Playwright Browser Install
# ------------------------------------------------------------------------------
step "Installing Playwright browsers..."

npx playwright install chromium 2>/dev/null && \
    info "Chromium browser installed for automation skills" || \
    warn "Playwright browser install failed -- agent-browser may not work"

# ------------------------------------------------------------------------------
# Step 10: Optional Checks
# ------------------------------------------------------------------------------
step "Checking optional dependencies..."

if command -v ffmpeg &>/dev/null; then
    info "FFmpeg found -- video-master and yt-intelligence screenshot features available"
else
    warn "FFmpeg not found -- video-master and yt-intelligence screenshots will not work"
    echo "  Install: brew install ffmpeg (macOS) or apt install ffmpeg (Linux)"
fi

# ------------------------------------------------------------------------------
# Done!
# ------------------------------------------------------------------------------
echo ""
echo "============================================"
echo "  ExSecAI Setup Complete!"
echo "============================================"
echo ""
echo "  Start the dashboard:"
echo "    node scripts/dashboard/server/index.js"
echo ""
echo "  Start the supervisor (task runner):"
echo "    node scripts/supervisor.js"
echo ""
echo "  Optional post-install steps:"
echo "    - Edit MEMORY/core.md with your profile info"
echo "    - Edit MEMORY/SOUL.md to customize the AI persona"
echo "    - Setup Google Workspace:"
echo "        cd .pi/skills/google-all"
echo "        uv run python google_cli.py authorize --email YOUR_EMAIL"
echo "    - Setup Telegram bot:"
echo "        Edit CONFIG/channels-config.json with your bot token"
echo "        (Create a bot via @BotFather on Telegram)"
echo "    - Install FFmpeg for video/screenshot features"
echo ""
echo "  For full documentation: install/INSTALL.md"
echo ""
