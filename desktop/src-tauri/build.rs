fn main() {
    // Declare the app's own commands so they get `allow-*` permissions that the remote-origin
    // capability in capabilities/main.json can grant explicitly.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "update_tray_state",
            "notify_approval",
            "detect_clients",
            "configure_client",
            "unconfigure_client",
            "get_autostart",
            "set_autostart",
            "app_info",
            "begin_browser_login",
            "run_local_action",
        ]),
    ))
    .expect("failed to run tauri-build");
}
