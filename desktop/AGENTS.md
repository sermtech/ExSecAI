# desktop/ -- the Windows desktop shell (Tauri 2.12)

## Purpose

- A native window on the dashboard (`http://127.0.0.1:3001`), a tray menu, one
  instance at a time, optional start with Windows, and one local page
  (`ui/notrunning.html`) for when the dashboard is not running. Design and
  decisions: `docs/plans/2026-10-11-desktop-shell.md` (option B, owner
  2026-10-11). `guard.rs`, `net.rs` and parts of `logic.rs` are copied from an
  earlier Tauri shell, each saying so.

## Ownership

- Governs `desktop/` (`src-tauri/` Rust, `ui/` the local page).
- The server, `run_dashboard.bat` and its restart loop stay the root's. This
  app never re-implements or owns them.

## Local Contracts

- The app NEVER owns the dashboard. Its only lever is the "Start dashboard"
  button, which opens `run_dashboard.bat` in that script's OWN console
  (`cmd /c start`); closing or quitting the app leaves the server running.
- ONE launch at a time, decided ONLY by `logic::DashState::may_start` and
  re-checked in Rust on every click (never trusted from the page):
  `run_dashboard.bat` force-kills every listener on 3001/3002 when it starts,
  so a second launch kills the first. The button shows only when nothing
  listens, nothing answers, and no Start was clicked in the last 120 s. An open
  dashboard window switches to the local page only after 20 s with nothing
  listening (`DOWN_POLLS`), so the button cannot appear inside the bat's own
  3 s restart gap. Known gap: a bat started by hand seconds earlier, before
  its server binds, is invisible to that check.
- Permissions (`src/guard.rs` + `logic::permission_decision`): the dashboard's
  TOP document gets microphone, geolocation, clipboard read and autoplay with
  no prompt; the camera, every other kind, every other origin and EVERY
  iframe request are denied, and nothing is saved in the profile. Screen
  capture is not a WebView2 permission kind and was not tested (owner's call,
  2026-10-11).
- NO SOCKET WAIT ON THE MAIN THREAD. A plain (non-async) Tauri command runs ON
  the main thread, and a refused connect to a closed local port takes about
  2 s on Windows (measured 2026-10-11): the first build polled from such a
  command and the window went "Not Responding" for good. Commands are `async`
  and run checks through `off_main` (`spawn_blocking`); the watcher has its own
  thread; `net::probe` connects ONCE per check.
- The dashboard page reaches NO app command: `capabilities/default.json` lists
  no remote URL. Only `ui/` calls `dashboard_state` / `start_dashboard`.
- Links: the dashboard origin and the local page stay; any other web address,
  and every new window (`target="_blank"`), opens in the default browser; any
  other scheme is blocked.
- The repo path is fixed at BUILD time (`CARGO_MANIFEST_DIR/../..`): this app
  is built from, and for, one checkout.
- `EXSECAI_APP_PORT` is TEST MODE: another port, and Start never shows (it
  would launch the LIVE `run_dashboard.bat`, which clears 3001/3002).

## Work Guidance

- A decision goes in `src/logic.rs` as a pure function with a `cargo test`;
  `main.rs`, `net.rs` and `guard.rs` only carry decisions out.
- Manual runs against a throwaway dashboard on a spare port with
  `EXSECAI_APP_PORT`; never press Start against the live dashboard to test it.

## Verification

From `desktop/src-tauri`, with an LLVM build environment (no MSVC Build
Tools needed): `CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=lld-link`,
`CC`/`CXX=clang-cl`, `AR=llvm-lib`, `LIB` and `INCLUDE` pointing into
an xwin sysroot such as `~/.xwin`,
and `CARGO_BUILD_JOBS=4`.

```
cargo test --offline
cargo tauri build --bundles nsis
```

The installer lands in `target\release\bundle\nsis\ExSecAI_<version>_x64-setup.exe`,
a build artifact never committed. NSIS is cached in `%LOCALAPPDATA%\tauri\NSIS`
(pre-seed it when the bundler's own download is blocked).

## Child DOX Index

No child AGENTS.md.
