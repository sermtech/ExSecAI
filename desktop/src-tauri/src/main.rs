//! ExSecAI's desktop shell (docs/plans/2026-10-11-desktop-shell.md, option B):
//! one window on the dashboard at http://127.0.0.1:3001, a tray menu, and one
//! local page for when the dashboard is not running. It NEVER owns the
//! server: its only lever is the guarded "Start dashboard" button, which opens
//! `run_dashboard.bat` in that script's own console, exactly as a double-click
//! would. Closing the window hides it; "Quit app" ends only this app.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod guard;
mod logic;
mod net;

use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

use crate::logic::{DashState, NavAction, LOCAL_PAGES_ORIGIN};

const MAIN: &str = "main";
const LOCAL_PAGE: &str = "notrunning.html";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

struct Shared {
    port: u16,
    test_mode: bool,
    origin: String,
    /// The checkout this app was built from: run_dashboard.bat lives here.
    repo: PathBuf,
    start_clicked: Mutex<Option<Instant>>,
}

impl Shared {
    /// BLOCKING (a socket): call it from a worker thread, never the main one.
    fn state(&self, ask_http: bool) -> DashState {
        let (listening, answering) = net::probe(self.port, ask_http);
        let since = self.start_clicked.lock().unwrap().map(|t| t.elapsed().as_secs());
        logic::dash_state(answering, listening, since, self.test_mode)
    }
}

#[derive(Serialize)]
struct PageInfo {
    state: &'static str,
    port: u16,
    repo: String,
}

/// Run a blocking check on the async runtime's blocking pool. A plain
/// (non-async) Tauri command runs on the MAIN thread, and a socket wait there
/// froze the window.
async fn off_main<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// The local page's poll.
#[tauri::command]
async fn dashboard_state(shared: State<'_, Arc<Shared>>) -> Result<PageInfo, String> {
    let shared = shared.inner().clone();
    off_main(move || PageInfo {
        state: shared.state(true).label(),
        port: shared.port,
        repo: shared.repo.display().to_string(),
    })
    .await
}

/// The "Start dashboard" button.
#[tauri::command]
async fn start_dashboard(shared: State<'_, Arc<Shared>>) -> Result<(), String> {
    let shared = shared.inner().clone();
    off_main(move || launch(&shared)).await?
}

/// Re-checks the state here, never trusting the page: `run_dashboard.bat`
/// force-kills every listener on 3001/3002 when it starts, so a second launch
/// would kill a first that is still coming up.
fn launch(shared: &Shared) -> Result<(), String> {
    let state = shared.state(true);
    if !state.may_start() {
        return Err(format!("Not starting: the dashboard is {}.", state.label()));
    }
    let bat = shared.repo.join("run_dashboard.bat");
    if !bat.is_file() {
        return Err(format!("{} does not exist.", bat.display()));
    }
    // `start` gives the script its OWN console; this app does not own it.
    Command::new("cmd")
        .raw_arg(format!(
            "/c start \"ExSecAI Dashboard\" /D \"{}\" \"{}\"",
            shared.repo.display(),
            bat.display()
        ))
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Could not open run_dashboard.bat: {e}"))?;
    *shared.start_clicked.lock().unwrap() = Some(Instant::now());
    Ok(())
}

fn local_page() -> String {
    format!("{LOCAL_PAGES_ORIGIN}/{LOCAL_PAGE}")
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn navigate(app: &AppHandle, url: &str) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.navigate(url.parse().expect("a valid URL"));
    }
}

fn open_in_browser(url: &str) {
    if let Err(e) = tauri_plugin_opener::open_url(url, None::<&str>) {
        eprintln!("could not open {url} in the browser: {e}");
    }
}

/// Moves the window between the dashboard and the local page. On the local
/// page it asks `/api/status`; on the dashboard it only checks the port is
/// listening (no request, so no line in the dashboard's request log), and
/// switches away only after DOWN_POLLS misses in a row.
fn watcher(app: AppHandle, shared: Arc<Shared>, ready: mpsc::Receiver<Result<(), String>>) {
    if let Ok(Err(e)) | Err(e) = ready.recv().map_err(|e| e.to_string()) {
        panic!("could not install the permission gate: {e}");
    }
    let mut misses = 0u32;
    loop {
        let on_local = app
            .get_webview_window(MAIN)
            .and_then(|w| w.url().ok())
            .is_none_or(|u| u.as_str().starts_with(LOCAL_PAGES_ORIGIN));
        if on_local {
            if shared.state(true) == DashState::Up {
                *shared.start_clicked.lock().unwrap() = None;
                misses = 0;
                navigate(&app, &shared.origin);
            }
        } else if net::probe(shared.port, false).0 {
            misses = 0;
        } else {
            misses += 1;
            if misses >= logic::DOWN_POLLS {
                misses = 0;
                navigate(&app, &local_page());
            }
        }
        std::thread::sleep(Duration::from_secs(logic::POLL_SECS));
    }
}

fn build_tray(app: &AppHandle, origin: String) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open ExSecAI", true, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "Reload", true, None::<&str>)?;
    let browser = MenuItem::with_id(app, "browser", "Open in browser", true, None::<&str>)?;
    let enabled = app.autolaunch().is_enabled().unwrap_or(false);
    let autostart = CheckMenuItem::with_id(app, "autostart", "Start with Windows", true, enabled, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit app (dashboard keeps running)", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[
        &open,
        &reload,
        &browser,
        &PredefinedMenuItem::separator(app)?,
        &autostart,
        &PredefinedMenuItem::separator(app)?,
        &quit,
    ])?;
    TrayIconBuilder::with_id("exsecai")
        .icon(app.default_window_icon().expect("the bundle icon").clone())
        .tooltip("ExSecAI")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_window(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "open" => show_window(app),
            "reload" => {
                if let Some(w) = app.get_webview_window(MAIN) {
                    let _ = w.reload();
                }
            }
            "browser" => open_in_browser(&origin),
            "autostart" => {
                let al = app.autolaunch();
                let on = al.is_enabled().unwrap_or(false);
                if let Err(e) = if on { al.disable() } else { al.enable() } {
                    eprintln!("could not change Start with Windows: {e}");
                }
                let _ = autostart.set_checked(al.is_enabled().unwrap_or(false));
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .build(app)?;
    Ok(())
}

fn main() {
    let (port, test_mode) =
        logic::app_port(std::env::var("EXSECAI_APP_PORT").ok().as_deref()).unwrap_or_else(|e| panic!("{e}"));
    let autostarted = std::env::args().any(|a| a == "--autostart");
    // desktop/src-tauri -> the repo root, fixed at build time: this app is
    // built from, and for, one checkout.
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..");
    let repo = repo.canonicalize().unwrap_or(repo);
    let repo = PathBuf::from(repo.display().to_string().trim_start_matches(r"\\?\"));
    let shared = Arc::new(Shared {
        port,
        test_mode,
        origin: logic::dashboard_origin(port),
        repo,
        start_clicked: Mutex::new(None),
    });

    let app = tauri::Builder::default()
        // FIRST, so a second launch never gets as far as a window.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_window(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--autostart"])))
        .manage(shared.clone())
        .invoke_handler(tauri::generate_handler![dashboard_state, start_dashboard])
        .setup(move |app| {
            let handle = app.handle().clone();
            build_tray(&handle, shared.origin.clone())?;
            let dashboard = shared.origin.clone();
            let window = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App(LOCAL_PAGE.into()))
                .title("ExSecAI")
                .inner_size(1400.0, 900.0)
                .min_inner_size(420.0, 360.0)
                // Started at login, it stays in the tray.
                .visible(!autostarted)
                .on_navigation(move |url| match logic::navigation(url.as_str(), &dashboard) {
                    NavAction::Stay => true,
                    NavAction::OpenInBrowser => {
                        open_in_browser(url.as_str());
                        false
                    }
                    NavAction::Block => false,
                })
                .on_new_window(move |url, _features| {
                    if logic::new_window(url.as_str()) == NavAction::OpenInBrowser {
                        open_in_browser(url.as_str());
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            // Closing hides; only the tray's Quit ends the app.
            let w = window.clone();
            window.on_window_event(move |e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = w.hide();
                }
            });
            let (ready_tx, ready_rx) = mpsc::channel();
            let allowed = shared.origin.clone();
            window.with_webview(move |pw| {
                let r = guard::install(&pw.controller(), allowed).map_err(|e| e.to_string());
                let _ = ready_tx.send(r);
            })?;
            let shared = shared.clone();
            std::thread::spawn(move || watcher(handle, shared, ready_rx));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("build the ExSecAI app");

    app.run(|_app, event| {
        // Only an explicit exit (the tray's Quit) ends the app; the window
        // hiding does not.
        if let RunEvent::ExitRequested { api, code: None, .. } = event {
            api.prevent_exit();
        }
    });
}
