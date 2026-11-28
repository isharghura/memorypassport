//! macOS menu bar item. The dashboard pushes its state via `update_tray_state`; until then a sign-in menu shows.

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder, SubmenuBuilder};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Wry};

pub const TRAY_ID: &str = "main";
const RECENT_LIMIT: usize = 5;

/// `last_seen_at` is also sent by the dashboard; the menu doesn't display it, so serde ignores it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct TrayApp {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct TrayState {
    #[serde(default)]
    pub paused: bool,
    #[serde(default)]
    pub pending: f64,
    #[serde(default)]
    pub apps: Vec<TrayApp>,
    #[serde(default)]
    pub recent: Vec<String>,
}

impl TrayState {
    pub fn pending_count(&self) -> u64 {
        if self.pending.is_finite() && self.pending > 0.0 {
            self.pending.round() as u64
        } else {
            0
        }
    }
}

fn plural(n: u64, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

fn truncate(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(max - 1).collect::<String>())
    }
}

fn disabled(app: &AppHandle, text: &str) -> tauri::Result<MenuItem<Wry>> {
    MenuItemBuilder::new(text).enabled(false).build(app)
}

pub fn build_menu(app: &AppHandle, state: Option<&TrayState>) -> tauri::Result<Menu<Wry>> {
    let quit_hint = disabled(app, "Quitting doesn't revoke access — use Pause")?;
    let Some(s) = state else {
        return MenuBuilder::new(app)
            .text("signin", "Sign in to Memory Passport…")
            .separator()
            .text("open", "Open Dashboard")
            .separator()
            .text("quit", "Quit Memory Passport")
            .item(&quit_hint)
            .build();
    };

    let connected = s.apps.len() as u64;
    let status = if s.paused {
        "Paused — all agent access blocked".to_string()
    } else {
        format!("Active — {} connected", plural(connected, "app", "apps"))
    };
    let pending = s.pending_count();
    let pending_label = if pending > 0 {
        format!("{} pending approval{}…", pending, if pending == 1 { "" } else { "s" })
    } else {
        "No pending approvals".to_string()
    };

    let mut apps_menu = SubmenuBuilder::new(app, "Connected apps");
    if s.apps.is_empty() {
        apps_menu = apps_menu.item(&disabled(app, "No apps connected yet")?);
    }
    for a in &s.apps {
        let name = truncate(a.name.as_deref().unwrap_or("Unnamed app"), 40);
        let label = match a.status.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(st) => format!("{name} — {st}"),
            None => name,
        };
        apps_menu = apps_menu.item(&disabled(app, &label)?);
    }

    let mut recent_menu = SubmenuBuilder::new(app, "Recent activity");
    if s.recent.is_empty() {
        recent_menu = recent_menu.item(&disabled(app, "No recent activity")?);
    }
    for r in s.recent.iter().take(RECENT_LIMIT) {
        recent_menu = recent_menu.item(&disabled(app, &truncate(r, 60))?);
    }

    let (toggle_id, toggle_label) =
        if s.paused { ("resume", "Resume agent access") } else { ("pause", "Pause all agent access") };

    MenuBuilder::new(app)
        .item(&disabled(app, &status)?)
        .item(&MenuItemBuilder::with_id("approvals", pending_label).build(app)?)
        .item(&apps_menu.build()?)
        .item(&recent_menu.build()?)
        .separator()
        .text("open", "Open Dashboard")
        .text(toggle_id, toggle_label)
        .text("settings", "Settings…")
        .separator()
        .text("quit", "Quit Memory Passport")
        .item(&quit_hint)
        .build()
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_menu(app, None)?;
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(include_bytes!("../icons/tray-template@2x.png"))?)
        .icon_as_template(true)
        .tooltip("Memory Passport")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| crate::handle_menu(app, event.id().as_ref()))
        .build(app)?;
    Ok(())
}

pub fn apply(app: &AppHandle, state: &TrayState) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return Ok(()) };
    tray.set_menu(Some(build_menu(app, Some(state))?))?;
    let pending = state.pending_count();
    tray.set_title(if pending > 0 { Some(pending.to_string()) } else { None })?;
    let tooltip = if state.paused {
        "Memory Passport — paused".to_string()
    } else if pending > 0 {
        format!("Memory Passport — {pending} pending")
    } else {
        "Memory Passport".to_string()
    };
    tray.set_tooltip(Some(tooltip))?;
    Ok(())
}
