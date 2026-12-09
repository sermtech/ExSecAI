@echo off
setlocal enabledelayedexpansion

REM ==============================================================================
REM ExSecAI Setup Script -- Windows
REM One-command installer: setup.bat
REM ==============================================================================

set "SCRIPT_DIR=%~dp0"
cd /d "%SCRIPT_DIR%"

set PYTHONIOENCODING=utf-8

echo ============================================
echo   ExSecAI Setup
echo   AI Executive Secretary Platform
echo ============================================
echo.

REM ------------------------------------------------------------------------------
REM Step 1: Prerequisites Check
REM ------------------------------------------------------------------------------
echo ==^> Checking prerequisites...

where node >nul 2>&1
if errorlevel 1 (
    echo [FAIL] Node.js not found. Install from https://nodejs.org ^(LTS version 18+^)
    exit /b 1
)

for /f "tokens=1 delims=v" %%a in ('node -v') do set "NODE_RAW=%%a"
for /f "tokens=1 delims=." %%a in ('node -v') do set "NODE_VER=%%a"
set "NODE_VER=%NODE_VER:v=%"
if %NODE_VER% LSS 18 (
    echo [FAIL] Node.js 18+ required. Current: %NODE_RAW%. Install from https://nodejs.org
    exit /b 1
)
echo [OK] Node.js found

where python >nul 2>&1
if errorlevel 1 (
    echo [FAIL] Python not found. Install from https://python.org ^(3.10+^)
    exit /b 1
)
python -c "import sys; sys.exit(0 if sys.version_info >= (3,10) else 1)" >nul 2>&1
if errorlevel 1 (
    echo [FAIL] Python 3.10+ required. Install from https://python.org
    exit /b 1
)
echo [OK] Python 3.10+ found

where git >nul 2>&1
if errorlevel 1 (
    echo [FAIL] Git not found. Install from https://git-scm.com
    exit /b 1
)
echo [OK] Git found

REM ------------------------------------------------------------------------------
REM Step 2: Install uv (Python package manager)
REM ------------------------------------------------------------------------------
echo.
echo ==^> Checking uv package manager...

where uv >nul 2>&1
if errorlevel 1 (
    echo [WARN] uv not found -- installing...
    powershell -ExecutionPolicy ByPass -Command "irm https://astral.sh/uv/install.ps1 | iex"
    REM Refresh PATH
    set "PATH=%USERPROFILE%\.local\bin;%USERPROFILE%\.cargo\bin;%PATH%"
    where uv >nul 2>&1
    if errorlevel 1 (
        echo [FAIL] uv installation failed. Install manually: https://docs.astral.sh/uv/getting-started/installation/
        exit /b 1
    )
)
echo [OK] uv found

REM ------------------------------------------------------------------------------
REM Step 3: Node.js Dependencies
REM ------------------------------------------------------------------------------
echo.
echo ==^> Installing Node.js dependencies ^(root^)...
call npm install
if errorlevel 1 (
    echo [FAIL] npm install failed
    exit /b 1
)
echo [OK] Root dependencies installed

echo.
echo ==^> Installing dashboard client dependencies...
cd scripts\dashboard\client
call npm install
if errorlevel 1 (
    echo [FAIL] Client npm install failed
    cd /d "%SCRIPT_DIR%"
    exit /b 1
)
echo [OK] Client dependencies installed

echo.
echo ==^> Building dashboard client...
call npx tsc -b
if errorlevel 1 (
    echo [FAIL] TypeScript compilation failed
    cd /d "%SCRIPT_DIR%"
    exit /b 1
)
call npx vite build
if errorlevel 1 (
    echo [FAIL] Client build failed
    cd /d "%SCRIPT_DIR%"
    exit /b 1
)
echo [OK] Dashboard client built
cd /d "%SCRIPT_DIR%"

REM ------------------------------------------------------------------------------
REM Step 4: Environment File
REM ------------------------------------------------------------------------------
echo.
echo ==^> Setting up environment file...

if exist .env (
    echo [OK] .env already exists -- skipping
) else (
    echo.
    echo   ExSecAI requires an Anthropic API key to run AI agents.
    echo   Get one at: https://console.anthropic.com/settings/keys
    echo.
    set /p "API_KEY=  Enter your ANTHROPIC_API_KEY (or press Enter to skip): "

    copy install\.env.example .env >nul
    if defined API_KEY (
        powershell -NoProfile -Command "$k = [Environment]::GetEnvironmentVariable('API_KEY','Process'); if(-not $k){$k='%API_KEY%'}; (Get-Content .env) -replace 'your-anthropic-api-key-here', $k | Set-Content .env -Encoding UTF8"
        echo [OK] API key saved to .env
    ) else (
        echo [WARN] No API key entered. Edit .env later with your ANTHROPIC_API_KEY
    )
)

REM ------------------------------------------------------------------------------
REM Step 5: Directory Scaffold
REM ------------------------------------------------------------------------------
echo.
echo ==^> Creating directory structure...

if not exist "TASKS\GENERAL" mkdir "TASKS\GENERAL"
if not exist "TASKS\Work" mkdir "TASKS\Work"
if not exist "TASKS\Personal" mkdir "TASKS\Personal"
if not exist "TASKS\SELF" mkdir "TASKS\SELF"
if not exist "MEMORY\daily" mkdir "MEMORY\daily"
if not exist "MEMORY\knowledge" mkdir "MEMORY\knowledge"
if not exist "MEMORY\knowledge\personal" mkdir "MEMORY\knowledge\personal"
if not exist "MEMORY\locks" mkdir "MEMORY\locks"
if not exist "MEMORY\announcements" mkdir "MEMORY\announcements"
if not exist "RALPH" mkdir "RALPH"
if not exist "LIVE-ASSIST-SESSIONS" mkdir "LIVE-ASSIST-SESSIONS"
if not exist "TMP" mkdir "TMP"
if not exist "CONFIG\ralph-loops" mkdir "CONFIG\ralph-loops"
if not exist "PLANS" mkdir "PLANS"
if not exist "COUNCILS" mkdir "COUNCILS"
if not exist "WORKFLOWS" mkdir "WORKFLOWS"

echo [OK] Directory structure created

REM ------------------------------------------------------------------------------
REM Step 6: Default Configuration Files
REM ------------------------------------------------------------------------------
echo.
echo ==^> Setting up configuration files...

call :copy_default "channels-config"
call :copy_default "advanced-settings"
call :copy_default "projects-config"
call :copy_default "scheduler-config"
call :copy_default "evaluation-rules"
call :copy_default "summarization-rules"
call :copy_default "hooks-config"
call :copy_default "installed-skills"
call :copy_default "skill-registry"

REM ------------------------------------------------------------------------------
REM Step 7: Memory Templates
REM ------------------------------------------------------------------------------
echo.
echo ==^> Setting up memory files...

call :copy_memory "SOUL"
call :copy_memory "core"
call :copy_memory "system-overview"

if not exist "MEMORY\knowledge\personal\learnings.md" (
    echo # Personal Learnings> "MEMORY\knowledge\personal\learnings.md"
    echo [OK] Created MEMORY\knowledge\personal\learnings.md
)

if not exist "MEMORY\contacts.csv" (
    echo name,email,phone,role,organization,notes> "MEMORY\contacts.csv"
    echo [OK] Created MEMORY\contacts.csv
)

REM ------------------------------------------------------------------------------
REM Step 7b: Install Pi Extensions to agent directory
REM ------------------------------------------------------------------------------
echo.
echo ==^> Installing Pi SDK extensions...

if exist ".pi\extensions" (
    if not exist "%USERPROFILE%\.pi\agent\extensions" mkdir "%USERPROFILE%\.pi\agent\extensions"
    for /d %%d in (".pi\extensions\*") do (
        set "EXT_NAME=%%~nd"
        if not exist "%USERPROFILE%\.pi\agent\extensions\%%~nd" (
            xcopy /e /i /q /y "%%d" "%USERPROFILE%\.pi\agent\extensions\%%~nd" >nul
            echo [OK] Installed extension: %%~nd
        ) else (
            echo [OK] Extension already installed: %%~nd -- skipping
        )
    )
) else (
    echo [OK] No extensions to install
)

REM ------------------------------------------------------------------------------
REM Step 8: Python Skill Setup (Tier 1)
REM ------------------------------------------------------------------------------
echo.
echo ==^> Setting up Python skills...

call :setup_skill_pyproject "google-all"
call :setup_skill_pyproject "outlook-all"
call :setup_skill_pyproject "yt-intelligence"
call :setup_skill_pyproject "apply-pilot"

REM smart-crawler uses requirements.txt
if exist ".pi\skills\smart-crawler\requirements.txt" (
    echo   Setting up smart-crawler...
    cd ".pi\skills\smart-crawler"
    uv venv >nul 2>&1
    uv pip install -r requirements.txt >nul 2>&1
    if errorlevel 1 (
        echo [WARN] smart-crawler setup failed -- install later manually
    ) else (
        echo [OK] smart-crawler installed
    )
    cd /d "%SCRIPT_DIR%"
)

echo [OK] obsidian-vault -- zero dependencies, ready to use

REM ------------------------------------------------------------------------------
REM Step 9: Playwright Browser Install
REM ------------------------------------------------------------------------------
echo.
echo ==^> Installing Playwright browsers...

call npx playwright install chromium >nul 2>&1
if errorlevel 1 (
    echo [WARN] Playwright browser install failed -- agent-browser may not work
) else (
    echo [OK] Chromium browser installed for automation skills
)

REM ------------------------------------------------------------------------------
REM Step 10: Optional Checks
REM ------------------------------------------------------------------------------
echo.
echo ==^> Checking optional dependencies...

where ffmpeg >nul 2>&1
if errorlevel 1 (
    echo [WARN] FFmpeg not found -- video-master and yt-intelligence screenshots will not work
    echo   Install: choco install ffmpeg  or  download from https://ffmpeg.org/download.html
) else (
    echo [OK] FFmpeg found
)

REM ------------------------------------------------------------------------------
REM Done!
REM ------------------------------------------------------------------------------
echo.
echo ============================================
echo   ExSecAI Setup Complete!
echo ============================================
echo.
echo   Start the dashboard:
echo     node --import tsx/esm scripts\dashboard\server\index.js
echo     or: run_dashboard.bat
echo.
echo   Start the supervisor ^(task runner^):
echo     node scripts\supervisor.js
echo     or: run_supervisor.bat
echo.
echo   Optional post-install steps:
echo     - Edit MEMORY\core.md with your profile info
echo     - Edit MEMORY\SOUL.md to customize the AI persona
echo     - Setup Google Workspace:
echo         cd .pi\skills\google-all
echo         uv run python -X utf8 google_cli.py authorize --email YOUR_EMAIL
echo     - Setup Telegram bot:
echo         Edit CONFIG\channels-config.json with your bot token
echo         ^(Create a bot via @BotFather on Telegram^)
echo     - Install FFmpeg for video/screenshot features
echo.
echo   For full documentation: install\INSTALL.md
echo.
goto :eof

REM ==============================================================================
REM Helper Functions
REM ==============================================================================

:copy_default
if not exist "CONFIG\%~1.json" (
    if exist "install\config-defaults\%~1.default.json" (
        copy "install\config-defaults\%~1.default.json" "CONFIG\%~1.json" >nul
        echo [OK] Created CONFIG\%~1.json
    )
) else (
    echo [OK] CONFIG\%~1.json already exists -- skipping
)
goto :eof

:copy_memory
if not exist "MEMORY\%~1.md" (
    if exist "install\memory-defaults\%~1.default.md" (
        copy "install\memory-defaults\%~1.default.md" "MEMORY\%~1.md" >nul
        echo [OK] Created MEMORY\%~1.md
    )
) else (
    echo [OK] MEMORY\%~1.md already exists -- skipping
)
goto :eof

:setup_skill_pyproject
set "SKILL_DIR=.pi\skills\%~1"
if exist "%SKILL_DIR%\pyproject.toml" (
    echo   Setting up %~1...
    cd "%SKILL_DIR%"
    uv venv >nul 2>&1
    uv pip install -e . >nul 2>&1
    if errorlevel 1 (
        echo [WARN] %~1 setup failed -- install later manually
    ) else (
        echo [OK] %~1 installed
    )
    cd /d "%SCRIPT_DIR%"
)
goto :eof
