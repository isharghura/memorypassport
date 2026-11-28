//! Memory Passport desktop shell: loads the deployed dashboard in a native window and exposes a small native
//! bridge (menu bar, notifications, MCP client setup, launch at login, browser sign-in) to that origin via Tauri IPC.

mod auth;
mod clients;
mod keychain;
mod local_actions;
mod tray;

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as _};
use tauri_plugin_deep_link::DeepLinkExt as _;
use tauri_plugin_notification::NotificationExt as _;
use tauri_plugin_opener::OpenerExt as _;

const MAIN: &str = "main";
const DASHBOARD_PATH: &str = "/app";
const EVENT_NAVIGATE: &str = "mp://navigate";
const EVENT_SET_PAUSE: &str = "mp://set-pause";

#[derive(Default)]
struct AppState {
    tray: Mutex<Option<tray::TrayState>>,
    last_notified: Mutex<Option<String>>,
    /// True once the dashboard has pushed state, i.e. it is loaded, signed in and listening for our events.
    bridge_ready: AtomicBool,
    /// Browser-handoff sign-in waiting for its `memorypassport://auth` callback.
    pending_login: Mutex<Option<auth::PendingLogin>>,
}

#[derive(Clone, Serialize)]
struct NavigatePayload<'a> {
    path: &'a str,
}

#[derive(Clone, Serialize)]
struct PausePayload {
    paused: bool,
}

fn dashboard_url(path: &str) -> Url {
    Url::parse(clients::ALLOWED_BASE_URL)
        .and_then(|u| u.join(path))
        .expect("static dashboard URL is valid")
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(w) = app.get_webview_window(MAIN) {
        return Some(w);
    }
    match create_main_window(app) {
        Ok(w) => Some(w),
        Err(e) => {
            eprintln!("[memory-passport] could not create window: {e}");
            None
        }
    }
}

fn create_main_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(dashboard_url(DASHBOARD_PATH)))
        .title("Memory Passport")
        .inner_size(1280.0, 820.0)
        .min_inner_size(980.0, 640.0)
        .center()
        .build()
}

fn show_window(app: &AppHandle) -> Option<WebviewWindow> {
    let w = main_window(app)?;
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    Some(w)
}

/// Shows the window on `path`: via the dashboard's router when it's listening, else by loading the URL.
fn show_and_navigate(app: &AppHandle, path: &str) {
    let Some(w) = show_window(app) else { return };
    let state = app.state::<AppState>();
    if state.bridge_ready.load(Ordering::SeqCst) {
        let _ = app.emit(EVENT_NAVIGATE, NavigatePayload { path });
    } else {
        let _ = w.navigate(dashboard_url(path));
    }
}

pub(crate) fn handle_menu(app: &AppHandle, id: &str) {
    match id {
        "signin" | "open" => show_and_navigate(app, DASHBOARD_PATH),
        "approvals" => show_and_navigate(app, "/app/approvals"),
        "settings" => show_and_navigate(app, "/app/settings"),
        "pause" | "resume" => {
            let paused = id == "pause";
            let state = app.state::<AppState>();
            if state.bridge_ready.load(Ordering::SeqCst) {
                let _ = app.emit(EVENT_SET_PAUSE, PausePayload { paused });
            } else {
                // The dashboard isn't loaded/signed in, so nothing can call the backend yet: let the user sign in.
                show_and_navigate(app, DASHBOARD_PATH);
            }
        }
        "quit" => app.exit(0),
        _ => {}
    }
}

/// Falls back to the bundled offline page if the dashboard is unreachable at launch.
fn check_reachable(app: AppHandle) {
    std::thread::spawn(move || {
        let ok = std::process::Command::new("/usr/bin/curl")
            .args(["-sS", "-o", "/dev/null", "--max-time", "12", "--head"])
            .arg(clients::ALLOWED_BASE_URL)
            .status()
            .map(|s| s.success())
            .unwrap_or(true);
        if !ok {
            if let Some(w) = app.get_webview_window(MAIN) {
                if let Ok(url) = Url::parse("tauri://localhost/index.html") {
                    let _ = w.navigate(url);
                }
            }
        }
    });
}

// ---------------------------------------------------------------------------------------------------------------
// Bridge commands (see docs: desktop/README.md)
// ---------------------------------------------------------------------------------------------------------------

#[tauri::command]
fn update_tray_state(app: AppHandle, store: State<'_, AppState>, state: tray::TrayState) -> Result<(), String> {
    store.bridge_ready.store(true, Ordering::SeqCst);
    tray::apply(&app, &state).map_err(|e| format!("Could not update the menu bar: {e}"))?;
    *store.tray.lock().unwrap() = Some(state);
    Ok(())
}

#[tauri::command]
fn notify_approval(
    app: AppHandle,
    store: State<'_, AppState>,
    id: String,
    app_name: String,
    kind_label: String,
) -> Result<(), String> {
    let clean = |s: &str, max: usize| -> String {
        let s: String = s.chars().filter(|c| !c.is_control()).collect();
        let s = s.trim();
        if s.chars().count() > max { format!("{}…", s.chars().take(max - 1).collect::<String>()) } else { s.to_string() }
    };
    let name = match clean(&app_name, 40) {
        n if n.is_empty() => "An AI app".to_string(),
        n => n,
    };
    let kind = match clean(&kind_label, 60) {
        k if k.is_empty() => "do something".to_string(),
        k => k,
    };
    app.notification()
        .builder()
        .title("Approval needed")
        .body(format!("{name} wants to {kind}. Open Memory Passport to review."))
        .show()
        .map_err(|e| format!("Could not show the notification: {e}"))?;
    *store.last_notified.lock().unwrap() = Some(id);
    Ok(())
}

#[tauri::command]
async fn detect_clients() -> Result<Vec<clients::ClientInfo>, String> {
    tauri::async_runtime::spawn_blocking(clients::detect_clients).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn configure_client(client_type: String, token: String, base_url: String) -> Result<clients::ConfigureResult, String> {
    tauri::async_runtime::spawn_blocking(move || clients::configure_client(&client_type, &token, &base_url))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn unconfigure_client(client_type: String) -> Result<clients::ConfigureResult, String> {
    tauri::async_runtime::spawn_blocking(move || clients::unconfigure_client(&client_type))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| format!("Could not read the launch-at-login setting: {e}"))
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let al = app.autolaunch();
    let r = if enabled { al.enable() } else { al.disable() };
    r.map_err(|e| format!("Could not change the launch-at-login setting: {e}"))?;
    al.is_enabled().map_err(|e| e.to_string())
}

#[derive(Serialize)]
struct AppInfo {
    version: String,
    platform: String,
}

#[tauri::command]
fn app_info(app: AppHandle) -> AppInfo {
    AppInfo {
        version: app.package_info().version.to_string(),
        platform: format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH),
    }
}

/// Runs an approved "local" action (claimed by the dashboard from the backend) on this Mac.
#[tauri::command]
async fn run_local_action(action_type: String, params: serde_json::Value) -> local_actions::LocalActionResult {
    tauri::async_runtime::spawn_blocking(move || local_actions::run(&action_type, &params))
        .await
        .unwrap_or_else(|e| local_actions::LocalActionResult { ok: false, detail: format!("Local action crashed: {e}") })
}

#[tauri::command]
fn begin_browser_login(app: AppHandle, store: State<'_, AppState>) -> Result<(), String> {
    let pending = auth::PendingLogin::new()?;
    let url = auth::browser_login_url(clients::ALLOWED_BASE_URL, pending.state())?;
    *store.pending_login.lock().unwrap() = Some(pending);
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|e| format!("Could not open your browser: {e}"))
}

/// Handles `memorypassport://` links; anything but a valid, expected sign-in callback is ignored.
fn handle_deep_links(app: &AppHandle, urls: Vec<Url>) {
    let store = app.state::<AppState>();
    for link in urls {
        let result = {
            let mut pending = store.pending_login.lock().unwrap();
            auth::accept_auth_link(&mut pending, &link, clients::ALLOWED_BASE_URL, std::time::Instant::now())
        };
        match result {
            Ok(dashboard) => {
                if let Some(w) = show_window(app) {
                    if let Err(e) = w.navigate(dashboard) {
                        eprintln!("[memory-passport] could not open the dashboard after sign-in: {e}");
                    }
                }
            }
            // Never log the link itself: it may carry a token.
            Err(reason) => eprintln!("[memory-passport] ignored deep link: {reason}"),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        // Must be first: a second launch focuses the running instance instead.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .manage(AppState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            tray::create(&handle)?;
            create_main_window(&handle)?;
            let h = handle.clone();
            app.deep_link().on_open_url(move |event| handle_deep_links(&h, event.urls()));
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                handle_deep_links(&handle, urls);
            }
            check_reachable(handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Memory Passport running in the menu bar.
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            update_tray_state,
            notify_approval,
            detect_clients,
            configure_client,
            unconfigure_client,
            get_autostart,
            set_autostart,
            app_info,
            begin_browser_login,
            run_local_action,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Memory Passport");

    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            show_window(app);
            let pending = app.state::<AppState>().last_notified.lock().unwrap().take();
            if pending.is_some() {
                show_and_navigate(app, "/app/approvals");
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (app, event);
    });
}
