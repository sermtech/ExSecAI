//! The desktop shell's DECISIONS, with no I/O, so `cargo test` proves them
//! without a window, a dashboard or a network. `main.rs`, `net.rs` and
//! `guard.rs` only carry the results out.
//!
//! `origin_of`, `navigation`, `new_window` and the shape of
//! `permission_decision` are copied from Butler's
//! `app/src-tauri/src/logic.rs` (read 2026-10-11). The differences: the
//! dashboard's page needs more than the microphone (section 4 of
//! docs/plans/2026-10-11-desktop-shell.md), and the shell never owns the
//! server -- it can only ask `run_dashboard.bat` to start, and only when
//! `dash_state` says nothing else is starting it.

/// The dashboard's plain-HTTP port. `EXSECAI_APP_PORT` overrides it for a
/// throwaway dashboard in a manual test, and puts the app in TEST MODE.
pub const DEFAULT_PORT: u16 = 3001;

/// Where Tauri serves the app's own page on Windows (`desktop/ui`).
pub const LOCAL_PAGES_ORIGIN: &str = "http://tauri.localhost";

/// After a Start click, how long nothing else may be started: the dashboard
/// may take this long to bind its port, and `run_dashboard.bat` force-kills
/// every listener on 3001/3002 when it starts, so a second launch inside
/// this window would kill the first.
pub const START_GRACE_SECS: u64 = 120;

/// Seconds between the app's checks of the dashboard.
pub const POLL_SECS: u64 = 2;

/// Consecutive polls with NOTHING listening before an open dashboard window
/// switches to the not-running page (20 s). `run_dashboard.bat` restarts a
/// crashed server after 3 s; switching on the first miss would show the
/// Start button inside exactly that gap.
pub const DOWN_POLLS: u32 = 10;

pub fn dashboard_origin(port: u16) -> String {
    format!("http://127.0.0.1:{port}")
}

/// The origin (`scheme://host[:port]`) of an absolute http(s) URL, or None
/// for anything else. Strict on purpose: it is the input to the permission
/// grant, so `http://127.0.0.1:3001@evil.example/` and
/// `http://127.0.0.1:3001.evil.example/` must not look like the dashboard.
pub fn origin_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "http" => "80",
        "https" => "443",
        _ => return None,
    };
    let end = rest.find(['/', '?', '#', '\\']).unwrap_or(rest.len());
    let authority = &rest[..end];
    if authority.contains(['@', '[', ']']) {
        return None;
    }
    let (host, port) = match authority.split_once(':') {
        Some((h, p)) => {
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            (h, Some(p))
        }
        None => (authority, None),
    };
    if host.is_empty() {
        return None;
    }
    let host = host.to_ascii_lowercase();
    match port {
        Some(p) if p != default_port => Some(format!("{scheme}://{host}:{p}")),
        _ => Some(format!("{scheme}://{host}")),
    }
}

/// A permission a page asked the webview for. Every WebView2 kind not named
/// here arrives as `Other`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Permission {
    Microphone,
    Geolocation,
    ClipboardRead,
    Autoplay,
    Camera,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Deny,
}

/// What the dashboard's TOP document may use with no prompt: the microphone
/// (wake word, dictation, captures), location (the header's Location
/// toggle), clipboard read (paste), autoplay (spoken replies). Nothing else,
/// and nothing at all for a request raised through an iframe -- WebView2
/// reports a delegated iframe's request under the TOP origin (measured by
/// Butler, 2026-10-07), and the dashboard embeds third-party iframes such as
/// YouTube. The camera is denied: its only use is the phone's screen-share
/// fallback. Screen capture is not a WebView2 permission kind; WebView2
/// handles `getDisplayMedia` itself (not tested, owner's call 2026-10-11).
pub fn permission_decision(
    request_uri: &str,
    kind: Permission,
    allowed_origin: &str,
    in_frame: bool,
) -> Decision {
    let from_dashboard = origin_of(request_uri).as_deref() == Some(allowed_origin);
    let allowed_kind = matches!(
        kind,
        Permission::Microphone | Permission::Geolocation | Permission::ClipboardRead | Permission::Autoplay
    );
    if allowed_kind && from_dashboard && !in_frame {
        Decision::Allow
    } else {
        Decision::Deny
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavAction {
    /// Load it in the app's window.
    Stay,
    /// Refuse it here and hand it to the default browser.
    OpenInBrowser,
    /// Refuse it and open nothing (a non-web scheme).
    Block,
}

/// The dashboard's origin and the app's own page stay in the window; any
/// other web address leaves for the default browser; any other scheme
/// (`file:`, `javascript:`, `ms-settings:`, ...) goes nowhere.
pub fn navigation(url: &str, dashboard: &str) -> NavAction {
    if url == "about:blank" {
        return NavAction::Stay;
    }
    match origin_of(url) {
        Some(o) if o == dashboard || o == LOCAL_PAGES_ORIGIN => NavAction::Stay,
        Some(_) => NavAction::OpenInBrowser,
        None => NavAction::Block,
    }
}

/// A window the page asked to open (`target=_blank`, `window.open`). Never
/// inside the app: a web address goes to the default browser, even the
/// dashboard's own, since this app has one window.
pub fn new_window(url: &str) -> NavAction {
    match origin_of(url) {
        Some(_) => NavAction::OpenInBrowser,
        None => NavAction::Block,
    }
}

/// The port to show, and whether it is TEST MODE (`EXSECAI_APP_PORT` set).
pub fn app_port(env: Option<&str>) -> Result<(u16, bool), String> {
    match env {
        None => Ok((DEFAULT_PORT, false)),
        Some(v) => v
            .trim()
            .parse::<u16>()
            .ok()
            .filter(|p| *p != 0)
            .map(|p| (p, true))
            .ok_or_else(|| format!("EXSECAI_APP_PORT={v:?} is not a port number")),
    }
}

/// Where the dashboard is, as far as the app can tell.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DashState {
    /// `GET /api/status` answers.
    Up,
    /// Something listens on the port but does not answer yet: booting.
    Booting,
    /// The app started it less than START_GRACE_SECS ago.
    Starting,
    /// Nothing listens and nothing was started: the Start button may show.
    Down,
    /// Down, but in TEST MODE, where Start would launch the LIVE
    /// `run_dashboard.bat` -- which clears 3001/3002 -- so it never shows.
    DownTestMode,
}

impl DashState {
    /// The name the local page reads.
    pub fn label(self) -> &'static str {
        match self {
            DashState::Up => "up",
            DashState::Booting => "booting",
            DashState::Starting => "starting",
            DashState::Down => "down",
            DashState::DownTestMode => "test",
        }
    }

    /// The ONE place that permits a launch.
    pub fn may_start(self) -> bool {
        self == DashState::Down
    }
}

pub fn dash_state(answering: bool, listening: bool, secs_since_start: Option<u64>, test_mode: bool) -> DashState {
    if answering {
        DashState::Up
    } else if listening {
        DashState::Booting
    } else if secs_since_start.is_some_and(|s| s < START_GRACE_SECS) {
        DashState::Starting
    } else if test_mode {
        DashState::DownTestMode
    } else {
        DashState::Down
    }
}

// ================================================================== tests

#[cfg(test)]
mod tests {
    use super::*;

    const DASH: &str = "http://127.0.0.1:3001";

    #[test]
    fn origin_is_strict() {
        assert_eq!(origin_of("http://127.0.0.1:3001/chat?x=1").as_deref(), Some(DASH));
        assert_eq!(origin_of("HTTP://127.0.0.1:3001").as_deref(), Some(DASH));
        assert_eq!(origin_of("http://127.0.0.1:3001@evil.example/"), None);
        assert_eq!(origin_of("http://127.0.0.1:3001.evil.example/").as_deref(), None);
        assert_ne!(origin_of("http://127.0.0.1:30011/").as_deref(), Some(DASH));
        assert_eq!(origin_of("file:///C:/x"), None);
        assert_eq!(origin_of("https://example.com:443/a").as_deref(), Some("https://example.com"));
    }

    #[test]
    fn the_dashboard_top_document_gets_exactly_four_permissions() {
        for kind in [Permission::Microphone, Permission::Geolocation, Permission::ClipboardRead, Permission::Autoplay] {
            assert_eq!(permission_decision("http://127.0.0.1:3001/", kind, DASH, false), Decision::Allow, "{kind:?}");
        }
        for kind in [Permission::Camera, Permission::Other] {
            assert_eq!(permission_decision("http://127.0.0.1:3001/", kind, DASH, false), Decision::Deny, "{kind:?}");
        }
    }

    #[test]
    fn iframes_and_other_origins_get_nothing() {
        assert_eq!(permission_decision("http://127.0.0.1:3001/", Permission::Microphone, DASH, true), Decision::Deny);
        assert_eq!(permission_decision("https://www.youtube.com/", Permission::Microphone, DASH, false), Decision::Deny);
        assert_eq!(permission_decision("http://127.0.0.1:3001@evil.example/", Permission::Microphone, DASH, false), Decision::Deny);
        assert_eq!(permission_decision("http://127.0.0.1:3002/", Permission::Microphone, DASH, false), Decision::Deny);
        assert_eq!(permission_decision("http://tauri.localhost/", Permission::Microphone, DASH, false), Decision::Deny);
    }

    #[test]
    fn navigation_keeps_the_dashboard_and_the_local_page_and_sends_the_rest_out() {
        assert_eq!(navigation("http://127.0.0.1:3001/tasks", DASH), NavAction::Stay);
        assert_eq!(navigation("http://tauri.localhost/notrunning.html", DASH), NavAction::Stay);
        assert_eq!(navigation("about:blank", DASH), NavAction::Stay);
        assert_eq!(navigation("https://github.com/", DASH), NavAction::OpenInBrowser);
        assert_eq!(navigation("http://127.0.0.1:3002/", DASH), NavAction::OpenInBrowser);
        assert_eq!(navigation("file:///C:/Windows/", DASH), NavAction::Block);
        assert_eq!(navigation("javascript:alert(1)", DASH), NavAction::Block);
    }

    #[test]
    fn new_windows_never_open_inside_the_app() {
        assert_eq!(new_window("http://127.0.0.1:3001/dl/x.pdf"), NavAction::OpenInBrowser);
        assert_eq!(new_window("https://example.com/"), NavAction::OpenInBrowser);
        assert_eq!(new_window("file:///C:/x"), NavAction::Block);
    }

    #[test]
    fn app_port_defaults_to_3001_and_an_override_is_test_mode() {
        assert_eq!(app_port(None), Ok((3001, false)));
        assert_eq!(app_port(Some(" 3995 ")), Ok((3995, true)));
        assert!(app_port(Some("0")).is_err());
        assert!(app_port(Some("abc")).is_err());
    }

    #[test]
    fn start_is_permitted_only_when_nothing_is_running_or_starting() {
        assert_eq!(dash_state(true, true, Some(5), false), DashState::Up);
        assert_eq!(dash_state(false, true, None, false), DashState::Booting);
        assert_eq!(dash_state(false, false, Some(10), false), DashState::Starting);
        assert_eq!(dash_state(false, false, Some(START_GRACE_SECS), false), DashState::Down);
        assert_eq!(dash_state(false, false, None, false), DashState::Down);
        assert_eq!(dash_state(false, false, None, true), DashState::DownTestMode);
        let permitted: Vec<DashState> = [
            DashState::Up, DashState::Booting, DashState::Starting, DashState::Down, DashState::DownTestMode,
        ]
        .into_iter()
        .filter(|s| s.may_start())
        .collect();
        assert_eq!(permitted, vec![DashState::Down]);
    }
}
