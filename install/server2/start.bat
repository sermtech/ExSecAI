@echo off
echo ============================================
echo File Share Server - Quick Start
echo ============================================
echo.

cd /d "%~dp0"

echo Checking Python installation...
python --version >nul 2>&1
if errorlevel 1 (
    echo ERROR: Python not found! Please install Python 3.10+
    echo Download from: https://python.org
    pause
    exit /b 1
)

echo Installing dependencies...
pip install -r requirements.txt

echo.
echo ============================================
echo Starting File Share Server...
echo ============================================
echo.
echo Local access:    http://localhost:8965
echo Network access:  http://192.168.1.50:8965
echo.
echo Press Ctrl+C to stop the server
echo ============================================
echo.

python server.py
