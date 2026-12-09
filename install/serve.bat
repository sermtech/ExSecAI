@echo off
setlocal enabledelayedexpansion

REM ExSecAI LAN Server Launcher
REM Serves beautiful landing page with download on port 52847

cd /d "%~dp0"

echo.
echo ============================================================
echo   ExSecAI LAN Server
echo ============================================================
echo.

REM Check Python
python --version >nul 2>&1
if %errorlevel% neq 0 (
    echo ERROR: Python not found. Install Python 3.10+ from https://python.org
    pause
    exit /b 1
)

REM Check tarball
if not exist "exsecai-portable.tar.gz" (
    echo WARNING: exsecai-portable.tar.gz not found in this directory
    echo.
)

echo Starting server...
echo.

REM Run server with UTF-8 encoding
python -X utf8 serve.py --quiet

pause
