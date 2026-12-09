@echo off
setlocal enabledelayedexpansion

echo ============================================
echo File Share Server - Kill Process
echo ============================================
echo.

set PORT=8965

echo Checking for processes using port %PORT%...
echo.

:: Find process using the port
for /f "tokens=5" %%a in ('netstat -aon ^| findstr :%PORT% ^| findstr LISTENING') do (
    set PID=%%a
    goto :found
)

goto :notfound

:found
echo [!] Found process using port %PORT%
echo     PID: %PID%
echo.

:: Get process name
for /f "tokens=1" %%b in ('tasklist /FI "PID eq %PID%" /FO CSV') do (
    if "%%b" neq "Image Name" set PROCESSNAME=%%b
)

echo     Process: %PROCESSNAME%
echo.

set /p CONFIRM="Kill this process? (Y/N): "
if /i not "%CONFIRM%"=="Y" (
    echo.
    echo Aborted.
    echo ============================================
    pause
    exit /b 0
)

echo.
echo Killing process %PID% (%PROCESSNAME%)...
taskkill /PID %PID% /F

if errorlevel 1 (
    echo.
    echo [!] Failed to kill process. Try running as Administrator.
    echo ============================================
    pause
    exit /b 1
) else (
    echo.
    echo [V] Process killed successfully!
    echo     Port %PORT% is now free.
    echo ============================================
    pause
    exit /b 0
)

:notfound
echo [V] No process found using port %PORT%
echo     The port is free to use.
echo ============================================
pause
exit /b 0
