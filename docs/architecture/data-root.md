# Data root model -- full record

The complete code/data separation record, including the dated incidents that produced
each rule, moved out of the root `AGENTS.md` on 2026-08-25. The root `AGENTS.md` keeps a
short summary; the full binding invariants are at the end of this file, the evidence first.

---

## Data root model (Phase 1: code/data separation)

- Two roots. **CODE_ROOT** = the repo (shipped code/assets: `scripts/`, `.pi/`,
  `TASKS-EXAMPLES/`, client `dist`), resolved from `__dirname`. **DATA_ROOT** =
  user-produced data (`TASKS MEMORY AGENTS CONFIG CHAT-SESSIONS LIVE-ASSIST-SESSIONS
  RALPH DOWNLOADS UPLOADS COUNCILS ROOMS CAPTURES`, `.env`, `ssl/`), resolved by
  `scripts/core/data-root.js#resolveDataRoot`: `--data-root=` flag >
  `EXSECAI_DATA_DIR` env > CODE_ROOT default (backward compat).
- An explicitly-set data root must already exist (fail fast). With nothing set,
  DATA_ROOT == CODE_ROOT == repo root, i.e. today's behavior byte-for-byte.
- Entrypoints resolve both via `scripts/dashboard/server/lib/server-roots.js`
  (dashboard) and `scripts/supervisor/roots.js` (supervisor). Supervisor spawns
  propagate the data root via `env.EXSECAI_DATA_DIR` and use the code-root-anchored
  `SUPERVISOR_SCRIPT`.
- **Sanctioned data-path definition sites (binding):** new data-dir paths are
  added ONLY in `scripts/dashboard/server/lib/workspace-context.js` (the frozen
  DataContext) and `scripts/core/ensure-workspace.js` (fresh-root seeder). Do not
  hardcode `path.join(<root>, 'TASKS'|'MEMORY'|...)` literals elsewhere; take the
  dir from the DataContext / a passed param. (Pre-existing `projectRoot`-relative
  literals in ~29 files remain as a deferred hygiene sweep -- they are
  functionally correct because every call site passes `projectRoot = dataRoot`.)
- **`ssl/` is DATA_ROOT, and regenerating a cert in the repo does nothing.**
  `server/index.js` builds `SSL_KEY`/`SSL_CERT` from `PROJECT_ROOT`, which is
  DATA_ROOT, so the pair the server serves is `<DATA_ROOT>/ssl/`. A cert written
  into the repo's `ssl/` is never read and nothing reports it. This is not
  hypothetical: the 2026-08-03 regeneration (adding the current LAN IP) went to
  the repo, and LAN HTTPS therefore failed validation until 2026-08-04 -- which
  also silently denied every secure-context API (geolocation, camera,
  microphone) on that route, because they are ABSENT rather than denied outside
  a secure context. After changing a cert, verify what is actually served:
  `echo | openssl s_client -connect <host>:3002 | openssl x509 -noout -ext subjectAltName`,
  and restart, since the pair is read once at boot.
- **Bind defaults to loopback; the network is opt-in** (`lib/bind-hosts.js`, 2026-12).
  `resolveBindHosts({httpsEnabled, env})` returns `{httpHost, httpsHost}`: `HOST` defaults to
  `127.0.0.1` and sets the HTTPS interface; HTTP retreats to `127.0.0.1` only while
  `httpsServer` exists (when HTTPS is off HTTP KEEPS `HOST`, so a failed TLS boot never
  strands the dashboard). `HTTP_HOST` overrides either way (empty = unset). A failed
  `httpsServer.listen` re-binds HTTP to `httpsHost` with a loud log.
  `assertNetworkExposureAllowed({hosts, env})` runs in `index.js` before any listen and
  throws (non-zero exit) when a host is not `127.0.0.0/8`, `DASHBOARD_PASS` is empty and
  `EXSECAI_ALLOW_OPEN_NETWORK` is not `1`. With `DASHBOARD_PASS` set,
  `lib/dashboard-auth.js` requires Basic auth on every HTTP request (including
  `/api/stream`) and every WebSocket upgrade, with NO loopback exemption (`tailscale serve`
  reaches the server from 127.0.0.1). `CONFIG/.local-token` (path: `core/ensure-workspace.js#localTokenPath`, the only definition, not in the DataContext; rewritten each boot once every listener is up, so a second start that dies on EADDRINUSE leaves the running instance's token alone) holds a random token that `dashboard-auth` accepts as header `x-exsecai-local-token` instead of Basic; `core/local-token.js` is the one helper internal callers use (loopback URLs only). `lib/request-guard.js` serves no CORS, refuses a WebSocket upgrade or non-GET request whose Origin differs from Host (403; `/hooks` and `/api/triggers/hook` exempt) and, with no password, a Host that is not a literal 127.d.d.d, localhost, [::1] or in `EXSECAI_ALLOWED_HOSTS` (one predicate: `core/loopback.js`). `/hooks` and `/api/triggers/hook` mount before it
  and keep their own tokens. A machine that wants the LAN sets `HOST`, `HTTP_HOST` and
  `EXSECAI_ALLOW_OPEN_NETWORK` in the gitignored `run_dashboard.local.bat`, which
  `run_dashboard.bat` calls first. Same-box callers dial `127.0.0.1`; with a password set
  they send the per-boot local token instead (`scripts/core/local-token.js`).
- **The tailnet route is `tailscale serve`, not an IP-SAN cert** (2026-08-12).
  `tailscale serve --bg --https=8443 http://127.0.0.1:3001` publishes the
  dashboard at `https://<machine>.<tailnet>.ts.net:8443` with a real Let's
  Encrypt cert that tailscaled provisions and renews, so no device installs the
  mkcert CA, no IP SAN can go stale, and the Windows firewall is not in the path
  (tailscaled terminates TLS and proxies to loopback). It composes with the
  loopback retreat rather than fighting it -- serve only ever needs 127.0.0.1.
  WebSocket upgrades survive the proxy (verified against `/ws/scheduler`: OPEN
  plus a real `scheduler_status` frame, chain verified). `:443` on this machine
  is already taken by an unrelated serve mapping to `127.0.0.1:8787`, hence 8443;
  serve accepts 443, 8443 and 10000 only. `PUBLIC_BASE_URL` in `<DATA_ROOT>/.env`
  must name this address, or every `/dl` link the YouTube skill builds is dead on
  the phone -- it pointed at the retreated `http://<tailscale-ip>:3001` from
  2026-08-04 until 2026-08-12.
- **Verifying an IP-SAN cert: use `-verify_ip`, not `-verify_hostname`.** The
  latter checks DNS names only and reports `62 (hostname mismatch)` against a
  perfectly good IP SAN, which reads exactly like a broken cert. Windows `curl`
  is also not the instrument here: it uses schannel and fails `--cacert` checks
  with `CERT_TRUST_REVOCATION_STATUS_UNKNOWN`. The browser-equivalent check is
  `echo | openssl s_client -connect <ip>:3002 -CAfile "$LOCALAPPDATA/mkcert/rootCA.pem" -verify_ip <ip>`,
  and validate the instrument by pointing it at an IP the cert does NOT carry --
  that must return `64 (IP address mismatch)`.
- **Migration:** `scripts/migrate-data-root.js --target=<dir>` prints a plan and
  exits (dry-run default); `--execute` COPIES the data items into the new root
  (never moves -- delete the repo copies manually after confidence). It only ever
  lists DATA items, never code dirs.

---

## Binding invariants (moved from the root AGENTS.md on 2026-11-13)

Full record, including the dated incidents that produced each rule:
`docs/architecture/data-root.md`. The binding invariants:

- Two roots. **CODE_ROOT** = the repo (shipped code and assets), resolved from
  `__dirname`. **DATA_ROOT** = user-produced data (`TASKS MEMORY AGENTS CONFIG
  CHAT-SESSIONS LIVE-ASSIST-SESSIONS RALPH DOWNLOADS UPLOADS COUNCILS ROOMS CAPTURES
  WORKFLOWS AUTOMATIONS TERMINALS CAPABILITIES .index`, `.env`, `ssl/`), resolved by
  `scripts/core/data-root.js#resolveDataRoot`:
  `--data-root=` flag > `EXSECAI_DATA_DIR` env > CODE_ROOT default. An explicitly-set
  data root must already exist (fail fast). With nothing set the two are equal, i.e.
  today's behavior byte-for-byte.
- **The memory store lives in `.index/` BESIDE `MEMORY/`, never inside it**
  (`core/memory-index.js#memoryIndexDbPath`, the one definition; moved 2026-09-30).
  `MEMORY/` is the folder of files to read, so with the store inside it every agent
  `grep -r MEMORY/` read the whole store -- 78 GB -- and two chat turns sat 15 minutes
  until the tool watchdog killed them.
- **Sanctioned data-path definition sites (binding):** new data-dir paths are added
  ONLY in `scripts/dashboard/server/lib/workspace-context.js` (the frozen DataContext)
  and `scripts/core/ensure-workspace.js` (fresh-root seeder). Do not hardcode
  `path.join(<root>, 'TASKS'|'MEMORY'|...)` literals anywhere else.
- **`process.cwd()` IS NEVER THE DATA ROOT.** `run_dashboard.bat` does
  `cd /d "%~dp0"`, so the server's cwd is CODE_ROOT. `path.join(process.cwd(),
  'CONFIG'|'TASKS'|...)` therefore reads the repo's copy while every other reader
  uses the real data root, and the two `advanced-settings.json` genuinely
  disagreed (repo `email_delete: "blocked"` vs live `"approval_required"`). Fixed
  in `agent-chat.js#getChatModelOverride` and `scripts/status.js` on 2026-09-08. A
  module with no `projectRoot` in scope takes `resolveDataRoot({ codeRoot })` off
  its own `__dirname`, the pattern `lib/log-error.js` already uses.
- **The repo NO LONGER CONTAINS a data root.** On 2026-09-08 `TASKS MEMORY CONFIG
  COUNCILS CHAT-SESSIONS LIVE-ASSIST-SESSIONS RALPH DOWNLOADS UPLOADS CAPTURES
  WORKFLOWS workspaces workspace ssl` and the contents of `TMP/` were untracked,
  fully copied into the data root, then MOVED out to
  a quarantine folder on the same volume (so a rename).
  `TMP/.gitkeep` stayed because it is tracked. The quarantine carries a
  `MANIFEST.txt` of per-directory counts and is the rollback path; delete it once
  confident. `.gitignore` still covers those names so a stray write into CODE_ROOT
  can never be committed again.
  - The gate for the move was `robocopy /E /XC /XN /XO` in `/L` (list-only) mode
    reporting ZERO files still to copy, per directory. That flag set writes only
    files the destination LACKS, so it can never overwrite; re-running it with
    `/L` asks "what would still be copied" and zero is the proof. Under MSYS it
    needs `MSYS2_ARG_CONV_EXCL='*'` and `cygpath -w` paths, or the shell rewrites
    `/E` into `E:/` and it refuses to run at all.
  - Verified after the move: full non-browser suite 3308/3308, and the server
    boots against a fresh empty data root on a spare port and answers
    `/api/tasks` 200.
  - **EXPECT THESE DIRECTORIES TO REAPPEAR EMPTY.** The suite run itself recreated
    eleven of them within a minute: something under test calls `ensureWorkspace`
    without an explicit root, DATA_ROOT falls back to CODE_ROOT, and the seeder
    writes the three CONFIG defaults, `WORKFLOWS/.templates` and a set of empty
    dirs. That is seeded skeleton, never user data, and it is gitignored so it
    cannot be committed -- but do NOT read a `TASKS/` in the repo as evidence the
    data root moved back. Check whether it has content before concluding anything.
  - `AGENTS/` IS THE EXCEPTION and stays tracked: `build-package.sh:102` ships it
    as the default agent-role set, so it is CODE. Nineteen roles existed only in
    the repo and the live app could not see them; they were copied into the data
    root on 2026-09-08, so the data root now holds all 38. Adding a role means
    adding it in BOTH places.
  - `RALPH/` was recorded as a **gitlink** (mode 160000) with no `.gitmodules` --
    it is a real nested git repo, so a fresh clone got an empty directory and no
    way to fill it. Dropped from the index; the nested repo's own history is
    untouched and the live copy at `<DATA_ROOT>/RALPH` has the same commits plus
    six newer projects.
- **`ssl/` is DATA_ROOT.** A cert regenerated into the repo's `ssl/` is never read and
  nothing reports it. After changing a cert, verify what is actually served
  (`openssl s_client` + `x509 -noout -ext subjectAltName`) and restart -- the pair is
  read once at boot.
- **IPv4 ONLY: bind and dial `127.0.0.1`, never the name `localhost`** (owner decision
  2026-10-25). This machine resolves `localhost` to `::1` first; the app listens on IPv4
  only (`127.0.0.1` by default), so a caller dialing `localhost` knocks on a family nothing serves,
  and a dev server bound to `localhost` lands on `::1` where tools dialing `127.0.0.1`
  cannot reach it (both happened 2026-10-25). `lib/bind-hosts.js` REFUSES an IPv6 or
  hostname `HOST`/`HTTP_HOST` at boot; the Vite dev server binds and proxies to
  `127.0.0.1`; skills, scripts and `test/manual` dial `127.0.0.1`. LAN and Tailscale are
  unaffected (both IPv4). `new URL(x, 'http://localhost')` parse bases are not network
  calls and stay.
- **Reachability is only settled by a probe from another host.** Windows loops back a
  connection to your own LAN IP, so a same-box `curl http://<lan-ip>` answers 200
  whatever the socket is bound to.
- **The tailnet route is `tailscale serve`, not an IP-SAN cert.**
  `tailscale serve --bg --https=8443 http://127.0.0.1:3001`. `PUBLIC_BASE_URL` in
  `<DATA_ROOT>/.env` must name that address or every generated `/dl` link is dead off-box.
- **Verifying an IP-SAN cert uses `-verify_ip`, not `-verify_hostname`**, and not
  Windows `curl` (schannel fails `--cacert` with `CERT_TRUST_REVOCATION_STATUS_UNKNOWN`).
- **Migration:** `scripts/migrate-data-root.js --target=<dir>` prints a plan and exits;
  `--execute` COPIES data items into the new root and never moves them.
