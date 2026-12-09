@echo off
cd /d "%~dp0"
REM EXSECAI_DATA_DIR (optional): store user data outside the repo. Inherited by
REM node automatically; defaults to the repo root when unset (today's behavior).
if defined EXSECAI_DATA_DIR echo Data root: %EXSECAI_DATA_DIR%
setlocal enabledelayedexpansion
if exist supervisor.log (
    for %%A in (supervisor.log) do set fsize=%%~zA
    if !fsize! GTR 10485760 move /Y supervisor.log supervisor.log.bak >nul 2>&1
)
endlocal
node scripts\supervisor.js >> supervisor.log 2>&1
