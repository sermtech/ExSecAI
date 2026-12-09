# scripts/dashboard/terminal-host

## Purpose

The terminal host: a DETACHED Node process that owns every terminal shell, so a
dashboard restart does not end them. The dashboard server is its client. Plan and
the Orca research behind it: `docs/plans/2026-10-16-terminal-survival-plan.md`.

## Ownership

- `host.js` -- the entry (plain `node`, no tsx). Binds the pipe, then writes its
  token and info files, serves clients, exits when idle.
- `pty-sessions.js` -- the session table: node-pty shells, one
  `server/lib/terminal-emulator.js` per session, the OSC 133 parser and activity
  reducer, input-line and agent-resume tracking (Claude, Codex, OpenCode, Pi; the agent
  table is `scripts/core/terminal-agents.js`), and checkpoints
  (`server/lib/terminal-checkpoint.js`), written HERE because the host outlives the server.
- `agent-session.js` -- the one reader/writer of `<terminalsDir>/<id>/agent-session.json`.
- `agent-session-hook.js` -- the agents' hook CLI (Claude/Codex SessionStart, stdin JSON) and
  `--install` / `--uninstall` of every agent's hook; `agent-hooks/` holds the OpenCode plugin
  and Pi extension templates it installs. Plan: `docs/plans/2026-11-13-terminal-auto-resume-plan.md`.
- `client.js` -- the server's side: spawn the host, connect, hello, request/reply, events.
- `protocol.js` -- the one definition of the version, paths, limits and NDJSON framing.
- Not owned: the registry, routes, WebSocket fan-out, voice target and activity topic
  stay in `server/lib/terminal-session-manager.js` (contract in `server/lib/AGENTS.md`).

## Local Contracts

- **One host per TERMINALS directory.** Pipe
  `\\.\pipe\exsecai-terminal-host-v<PROTOCOL_VERSION>-<sha256(resolved terminalsDir)[:12]>` on Windows;
  on Linux the same name as an ABSTRACT socket (leading NUL, logged as `@name`: no file, freed by the
  kernel when the host dies, so a killed host never blocks the next one); on macOS a `.sock` in tmpdir;
  token in `<terminalsDir>/host-v<N>.token`, pid/version/codeHash in `host-v<N>.json`,
  log in `<terminalsDir>/host.log` (trimmed past 4 MB only when a host is spawned).
  Keyed by the terminals directory, not the data root, so a test's temp dir can never
  reach the live host.
- **Spawned detached** (`detached`, `windowsHide`, stdio to host.log). NEVER inherit the
  server's stdout: `run_dashboard.bat` pipes it into a log sink that would stay open.
  The restart loop frees ports 3001/3002 only, so the host (a pipe, no port) survives it.
- **A losing host never overwrites the winner.** Token and info files are written only
  after the pipe is won; nothing ever unlinks a pipe or file another process owns.
- **The token NEVER crosses the pipe (protocol v2).** Hello is a two-way HMAC
  challenge-response: each side proves it holds the token over the other's nonce, so a
  squatter that grabbed the pipe name while no host ran learns nothing and is refused.
  The token file is restricted to the current user with icacls before it is put in place
  (Windows ignores `0o600`; the live TERMINALS folder inherits Authenticated Users Modify).
  Requests use `rid`; output events carry a per-session `seq`, and a snapshot returns the seq it
  covers, so attach replays with no gap and no duplicate.
- **The server holds host events until it has reconciled the session list.** A host
  session NOT in the registry is killed and its checkpoint folder deleted (it was
  closed while the server was down).
- **A dropped connection is NOT host death.** The server first reconnects WITHOUT
  spawning (at most 10 per 60 s) and re-adopts everything -- no stop, no `exit`; views get
  a fresh replay. Only a connect that fails with ENOENT/ECONNREFUSED is death: every
  terminal goes stopped (cold restore from its checkpoint) and the host is respawned, at
  most 3 times per 60 s, after which operations answer 503 `host_down` until
  `POST /api/terminal/host/restart`. ConPTY closes with the host, so a dead host leaves no
  orphan shells -- but a conhost stuck mid-write outlived a plain kill of its host
  (2026-11-28), so a stuck host is ended with its whole tree (below). A shell is reaped within
  6 s of its console closing (on Windows the close first drains for up to 3 s) and host
  shutdown waits for it.
- **A STUCK host is ended and replaced.** A host that is there but cannot be reached -- the
  connect times out, no hello reply within 5 s, or 3 requests in a row unanswered (the
  client's `'stuck'` event), or a request on a fresh connection never answered -- is stuck.
  A restart first gives a connected host 5 s to answer one request. At boot, on a reconnect and
  on a restart the server ends it with its whole process tree (a stuck conhost outlived a plain
  kill) and respawns, ONLY after `client.js#isTerminalHostProcess` shows the pid on record
  runs this directory's `host.js`. Anything else is left running: the dashboard still
  boots, every terminal is stopped and operations answer 503 (test H7).
- **Nothing may exceed the line limit.** Writes are split into 1 MB requests (a paste
  is never refused), a request over the limit is refused client-side, snapshots and
  checkpoints drop their OLDEST history to fit 16 MB (logged), an oversized reply
  becomes an error and an oversized event is dropped. Exit events carry no checkpoint;
  the server reads it from disk. node-pty's Windows input pipe gets an error handler (a
  40 MB paste into a busy shell otherwise crashed the host with `write EOF`).
- **Windows: a shell's console is closed only after its output is drained.** node-pty's kill
  (ClosePseudoConsole) blocks the host's one thread until conhost's last output is read, which
  froze the host forever when output was backed up (2026-11-28, test H6). `killShell` first ends
  the shell's process tree (`taskkill /T`), waits for 200 ms of quiet (at most 3 s), then closes.
  Never call `pty.kill()` outside `killShell` (the one exception: `guardInputPipe` refusing a
  shell that just spawned). A shell whose exit node-pty reported is never signalled: its handle
  is closed first, so its pid may be reused. Not covered: a console client outside the shell's
  tree that keeps printing past 3 s (logged; that close can still block).
- **A kill waits for an end already in flight**, so closing a terminal while its shell
  exits cannot rewrite the deleted checkpoint and resurrect it at the next boot.
- **Idle exit:** zero sessions AND zero clients for `IDLE_EXIT_MS` (10 min). A host with
  a shell never idles out.
- **Code changes do not reach a running host.** `codeHash` covers `hostSourceGraph()`
  (the host's real import graph plus the node-pty / @xterm package versions); the server
  compares it with disk and reports `stale` in `GET /api/terminal/host`. Deploying host
  code means `POST /api/terminal/host/restart`, which checkpoints and ENDS every shell; it
  reaches a host it is not connected to (a stuck one is ended, above), verifies the old pid
  is gone, and otherwise answers 503 `host_unresponsive` (stuck and not provably the host) /
  500 `host_still_running`. There is no UI for it yet. Bump `PROTOCOL_VERSION` for any wire change; a
  host of another version is left alone on its own pipe.
- The host keeps the environment of the server that first spawned it until it restarts.
- **Agent session ids come from the agents' own hooks.** Every shell gets
  `EXSECAI_TERMINAL_ID` and `EXSECAI_TERMINAL_DIR`; the hook (or plugin/extension) writes
  `agent-session.json` there and does nothing without the env, and NEVER prints to stdout
  (Claude puts SessionStart stdout into its context). At checkpoint time the host takes a
  record for the running agent written after it started; inside one invocation the FIRST
  record sticks and only `mayReplace` sources (/clear, resume...) replace it, so a nested
  `claude -p` or `pi -p` cannot take the terminal's conversation. No record: the line's own
  id, else Claude's transcript guess, else no resume. Codex runs a new hook only after the
  owner trusts it in Codex.
- **`endedBy` in checkpoints**: `null` while the shell lives (so a lost host leaves
  `null`), `'exit'` when it ended on its own; a checkpoint without the key is unknown. The
  server auto-resumes only `null` (`terminal_auto_resume` setting).

## Work Guidance

- Logic that must see every input or output byte belongs in the host
  (`pty-sessions.js`); never track it in the server too.
- Kill only PIDs you started. Every test kills its own host in `after()`.

## Verification

- `npx tsx --test --test-concurrency=1 $(ls test/*terminal*.test.js)` from the repo root.
  `--test-concurrency=1` is REQUIRED: a parallel run of the real-PTY files hung for
  77 minutes on 2026-10-16 (`test/terminal-subdir.test.js`).
- `test/terminal-host.test.js` covers survival (same shell PID across two managers),
  host killed, close while the server is down, token refusal, replay ordering and restart;
  `test/terminal-host-hardening.test.js` covers dropped-pipe reconnect, line limits,
  close-during-exit, the snapshot/seq point, the HMAC handshake and the import graph.

## Child DOX Index

None.
