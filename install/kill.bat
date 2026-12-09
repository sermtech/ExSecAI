@echo off
REM ExSecAI LAN Server Killer
REM Kills the serve.py process running on a specified port (or all serve.py instances)

setlocal enabledelayedexpansion

if "%1"=="" (
    echo.
    echo ============================================================
    echo   ExSecAI Server Killer
    echo ============================================================
    echo.
    echo Usage:
    echo   kill.bat 52847          [Kill server on default port]
    echo   kill.bat PORT           [Kill server on specific port]
    echo   kill.bat --all          [Kill all serve.py instances]
    echo   kill.bat                [Show this help]
    echo.
    exit /b 0
)

if "%1"=="--all" (
    echo Killing all serve.py instances...
    taskkill /F /IM python.exe /FI "WINDOWTITLE eq*serve.py*" 2>nul
    taskkill /F /IM python.exe /FI "COMMANDLINE eq*serve.py*" 2>nul

    REM Fallback: kill all Python processes (use with caution)
    for /f "tokens=2" %%A in ('tasklist ^| findstr python') do (
        taskkill /F /PID %%A 2>nul
    )
    echo Done.
    goto :eof
)

REM Kill by port number
set PORT=%1

echo Searching for process on port %PORT%...
echo.

REM Use netstat to find the PID
for /f "tokens=5" %%A in ('netstat -ano ^| findstr :%PORT%') do (
    set PID=%%A
)

if not defined PID (
    echo ERROR: No process found on port %PORT%
    echo.
    echo Try --all to kill all serve.py instances
    exit /b 1
)

echo Found PID: %PID% on port %PORT%
taskkill /F /PID %PID%

if %errorlevel% equ 0 (
    echo.
    echo SUCCESS: Process killed
) else (
    echo.
    echo ERROR: Could not kill process (may need admin rights)
)

exit /b %errorlevel%
