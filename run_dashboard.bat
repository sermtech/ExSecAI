@echo off
cd /d "%~dp0"
REM Per-machine settings (HOST, HTTP_HOST, DASHBOARD_PASS, EXSECAI_ALLOW_OPEN_NETWORK,
REM EXSECAI_DATA_DIR) live in run_dashboard.local.bat, which is gitignored.
if exist "%~dp0run_dashboard.local.bat" call "%~dp0run_dashboard.local.bat"
REM EXSECAI_DATA_DIR: user data lives OUTSIDE the repo (data separate from code).
REM Set it in the environment or in run_dashboard.local.bat. No default: a guessed
REM folder would silently start an empty instance.
if not defined EXSECAI_DATA_DIR (
    echo EXSECAI_DATA_DIR is not set. Set it to your data folder ^(see README, "The data root"^),
    echo for example in run_dashboard.local.bat:  set "EXSECAI_DATA_DIR=D:\ExSecAI-Data"
    exit /b 2
)

REM Bind address: the server listens on 127.0.0.1 only unless HOST / HTTP_HOST say
REM otherwise (lib/bind-hosts.js). A non-loopback bind with no DASHBOARD_PASS is
REM refused at boot unless EXSECAI_ALLOW_OPEN_NETWORK=1. Set these in
REM run_dashboard.local.bat. Plain HTTP off this box is NOT a secure context, so
REM microphone, camera and geolocation are ABSENT there -- use an HTTPS address.
REM
REM Reverse proxies: "tailscale serve", "tailscale funnel", nginx and the like reach this
REM server from 127.0.0.1, so a loopback bind does NOT protect it behind one. Set
REM DASHBOARD_PASS (in run_dashboard.local.bat) before putting any proxy in front.
REM EXSECAI_ALLOWED_HOSTS (comma list of host names) lets extra Host names through the
REM no-password DNS-rebinding check; adding a proxy name there WITHOUT DASHBOARD_PASS
REM opens the dashboard to everyone who can reach that name.

REM CONSOLE_LOG: where the server's stdout+stderr land. TRUNCATED once here, per
REM LAUNCH of this script, and appended to by each restart inside the loop -- so
REM it holds one session's full history and cannot grow without bound across
REM weeks of uptime the way an always-appending log would.
if not defined CONSOLE_LOG set "CONSOLE_LOG=%EXSECAI_DATA_DIR%\CONFIG\dashboard-console.log"
if not exist "%EXSECAI_DATA_DIR%\CONFIG" mkdir "%EXSECAI_DATA_DIR%\CONFIG"
break > "%CONSOLE_LOG%"

echo Data root: %EXSECAI_DATA_DIR%
echo Starting ExSecAI Dashboard.
if defined HOST (echo   HOST=%HOST%) else (echo   HOST not set: listening on 127.0.0.1 only)
if defined HTTP_HOST echo   HTTP_HOST=%HTTP_HOST%
echo   HTTP  port 3001, HTTPS port 3002 (HTTPS only when certificates load)
if defined DASHBOARD_PASS (echo   Login: Basic auth is ON) else (echo   Login: none)
echo   If HOST is not loopback and DASHBOARD_PASS is not set, the server refuses to start
echo   unless EXSECAI_ALLOW_OPEN_NETWORK=1 is set.
echo.
echo Press Ctrl+C twice to stop.

REM Restart back-off: if the server exits within FAST_EXIT_SECONDS of starting,
REM that counts as a "fast exit" (e.g. a zombie process is holding the port, so
REM the server crashes on every boot). FAST_EXIT_LIMIT consecutive fast exits
REM abort the loop instead of retrying forever (was: infinite ~5s crash loop,
REM dashboard down the whole time, crash log growing unbounded).
set "FAST_EXIT_SECONDS=10"
set "FAST_EXIT_LIMIT=3"
set "FAST_EXIT_STREAK=0"

:loop
REM FREE THE PORTS FIRST. An instance that did not exit cleanly -- or one killed
REM without its launcher, so this loop restarted while the old node still held
REM the socket -- makes every start fail to bind, and the back-off above then
REM aborts after three tries.       
REM
REM INSIDE the loop, not before it: the zombie-holding-the-port case is a
REM RESTART problem, not only a first-boot one.
REM
REM kill-ports.py rather than an inline netstat/taskkill, so the "which pid owns
REM this port" rule lives in ONE place. It kills LISTENERS ONLY -- `netstat |
REM findstr :3001` also matches every connection TO 3001, whose last column is
REM the CLIENT's pid, and an unfiltered sweep therefore kills the browser
REM talking to the dashboard (verified 2026-08-24: a real chrome.exe pid was
REM among the matches).
if defined EXSECAI_PYTHON (set "SWEEP_PY=%EXSECAI_PYTHON%") else (set "SWEEP_PY=python")
"%SWEEP_PY%" --version >nul 2>&1
if errorlevel 1 (
    echo [warn] EXSECAI_PYTHON/python does not run -- skipping the port sweep. A stale process on 3001/3002 will make this fail to bind.
) else (
    for %%P in (3001 3002) do "%SWEEP_PY%" -X utf8 "%~dp0kill-ports.py" --force --port %%P
)

echo [%date% %time%] Starting dashboard server... (console -^> "%CONSOLE_LOG%")
echo [%date% %time%] --- dashboard starting --- >> "%CONSOLE_LOG%"
for /f %%T in ('powershell -NoProfile -Command "[int][double]::Parse((Get-Date -UFormat %%s))"') do set "START_S=%%T"
REM --import tsx/esm: the server reaches the automation graph engine
REM (scripts\automation\), which is TypeScript with .ts import specifiers and is
REM excluded from the root tsconfig on purpose. Plain node cannot load it, so
REM starting the server without this loader breaks /workflows for any workflow
REM with "engine": "graph". tsx is a runtime DEPENDENCY for that reason, not a
REM devDependency -- an `npm ci --omit=dev` install will not boot without it.
REM STDOUT GOES TO A FILE THROUGH A PIPE, not a redirect: a Node child whose stdout is
REM redirected to a file (>>) gets a SyncWriteStream, so every console.log is a blocking
REM disk write on the event loop (stalls of up to 73 s were measured). A pipe gives an
REM asynchronous Socket; scripts\console-log-sink.js does the file append in its own
REM process. COST: %errorlevel% after a pipe is the SINK's exit code, not the server's,
REM so the "Server exited" message below prints no code (it printed the sink's 0 for a
REM server that crashed, 2026-12-02); the error itself is in the console log. The
REM fast-exit back-off uses RUN_SECONDS. Until 2026-09-17 the console
REM went nowhere at all,
REM which meant the event-loop delay histogram index.js has printed every 60
REM seconds for months -- the one number that says whether a wedge was a blocked
REM loop -- was discarded as fast as it was produced. Every wedge reported in
REM 2026-09 had already measured its own cause and thrown it away.
REM The histogram ALSO writes to CONFIG\dashboard-health.log from inside the
REM server (lib/crash-log.js#logHealth, rotated at 2MB), so that record survives
REM however the server was launched -- this file is the fuller transcript.
REM Watch it live from another shell:
REM   powershell -NoProfile -Command "Get-Content -Wait '<DATA_ROOT>\CONFIG\dashboard-console.log'"
node --import tsx/esm scripts\dashboard\server\index.js 2>&1 | node scripts\console-log-sink.js "%CONSOLE_LOG%"
for /f %%T in ('powershell -NoProfile -Command "[int][double]::Parse((Get-Date -UFormat %%s))"') do set "END_S=%%T"
set /a "RUN_SECONDS=END_S-START_S"

if %RUN_SECONDS% LSS %FAST_EXIT_SECONDS% (
    set /a "FAST_EXIT_STREAK+=1"
) else (
    set "FAST_EXIT_STREAK=0"
)

echo [%date% %time%] Server exited after %RUN_SECONDS%s. Its last lines are in "%CONSOLE_LOG%".

if %FAST_EXIT_STREAK% GEQ %FAST_EXIT_LIMIT% (
    echo [%date% %time%] server exited %FAST_EXIT_LIMIT% times in under %FAST_EXIT_SECONDS%s each -- aborting. Read the last error in "%CONSOLE_LOG%".
    goto :eof
)

echo Restarting in 3s -- Ctrl+C to stop.
timeout /t 3 /nobreak >nul
goto loop
