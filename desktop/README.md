# Memory Passport for macOS

A native macOS app (Tauri 2) for Memory Passport — *Switch your AI. Keep yourself.* It runs in the menu bar, shows
native approval notifications, lets you pause all agent access with one click, and sets up your local AI apps (Claude
Code, Claude Desktop, Cursor, Codex, omp) to use the Memory Passport MCP connector.

The window shows the same dashboard as the web app (https://memory-passport-f1fb5efc.base44.app/app). Sign-in, data and
rules all live in the Memory Passport backend; the app adds native features on top through a small IPC bridge.

## Install

1. Download `MemoryPassport-macos-arm64.dmg` (Apple Silicon) and drag **Memory Passport** to Applications.
2. The app is **not signed or notarized** (ad-hoc signature only), so Gatekeeper blocks the first launch. Either
   right-click the app → **Open** → **Open**, or run:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/Memory Passport.app"
   ```

3. Sign in: choose **Sign in with your browser** (recommended, works with Google, passkeys and Touch ID) or use email
   and password in the app window. Allow notifications when macOS asks (first approval notification).

## Features

- **Menu bar item**: status (Active / Paused), pending approval count next to the icon, connected apps, recent activity,
  Open Dashboard, Pause / Resume all agent access, Settings, Quit.
- **Runs in the background**: closing the window keeps the app in the menu bar; the dashboard keeps checking for
  approvals. Clicking the Dock icon reopens the window (on the approvals page if a notification was shown).
- **Native approval notifications**: "Approval needed — <app> wants to <action>". Notifications never include the
  action's details; review them in the app.
- **One-click AI app setup**: detects installed MCP clients and adds/removes only the `memory-passport` server entry.
  Your other servers and settings are preserved, the original config is backed up once to
  `<config>.memory-passport.bak`, and the connection token is stored in the macOS Keychain (service
  `memory-passport`, account = app type) instead of the config file. The connector (`~/.memory-passport/
  memory-passport-mcp.mjs`) reads it with `security find-generic-password` via `MEMORY_PASSPORT_TOKEN_KEYCHAIN`.
- **Launch at login**: off by default; enable it in Settings (uses a LaunchAgent).
- **Approved local actions** (LinkedIn messages): after you approve a `linkedin.send_message` request, the app sends
  it from your signed-in Safari — opens the recipient's profile in a new tab, checks the profile name, opens the
  chat, enters exactly the approved text, clicks Send once and confirms it appears in the conversation. It never
  retries; if delivery can't be confirmed it tells you to check LinkedIn.
- Single instance: launching it again focuses the running window.
- **Browser sign-in**: the app opens your default browser at `/desktop-link?state=<random>`; after you sign in there,
  the site hands the session back via `memorypassport://auth?token=…&state=…`. The app accepts only the link whose
  one-time `state` matches the sign-in it started (expires after 10 minutes, single use, JWT-charset token ≤4096
  chars) and ignores every other `memorypassport://` link.

Quitting the app does **not** revoke anything: agents keep their cloud access rules. Use **Pause all agent access** to
block them.

## Requirements and limitations

- macOS 11+ on Apple Silicon (the published DMG is arm64). Intel/Windows/Linux builds are untested.
- Not signed or notarized; see Install.
- Node.js 18+ is required for the MCP connector (found in `/opt/homebrew/bin`, `/usr/local/bin` or your login shell
  PATH).
- Google sign-in (passkeys/Touch ID) doesn't work inside the embedded webview — use **Sign in with your browser**.
- Browser sign-in needs the app to be the registered handler for `memorypassport://` (macOS does this when the app is
  in /Applications and has been opened once). If the app quits mid-sign-in, start again from the app.
- Notifications need permission on first use (System Settings → Notifications → Memory Passport).
- LinkedIn actions need Safari signed in to LinkedIn, Safari → Settings → Developer → **Allow JavaScript from Apple
  Events**, and allowing "Memory Passport wants to control Safari" on first use (System Settings → Privacy & Security →
  Automation). They depend on LinkedIn's current page structure and may break when LinkedIn changes it.
- Requires an internet connection; when the dashboard is unreachable at launch the app shows an offline page with Retry.
- The menu bar shows only what the dashboard last reported; it updates while the app is running and signed in.

## Develop

```bash
cd desktop
npm install
npx tauri dev                          # run
npx tauri build --bundles app,dmg      # build .app + .dmg (ad-hoc signed)
cd src-tauri && cargo test             # config-merge tests
cargo test -- --ignored keychain       # real Keychain round trip (touches your login keychain)
```

## Web ↔ native bridge

The dashboard detects `window.__TAURI__` and calls these commands (granted to the dashboard origin only, in
`src-tauri/capabilities/main.json`):

| Command | Args | Result |
| --- | --- | --- |
| `update_tray_state` | `{ state: { paused, pending, apps: [{name, status, last_seen_at}], recent: [string] } }` | rebuilds the menu bar item |
| `notify_approval` | `{ id, appName, kindLabel }` | native notification |
| `detect_clients` | — | `[{ client_type, name, installed, configured, config_path }]` |
| `configure_client` | `{ clientType, token, baseUrl }` | `{ ok, message, config_path }` |
| `unconfigure_client` | `{ clientType }` | `{ ok, message, config_path }` |
| `get_autostart` / `set_autostart` | — / `{ enabled }` | `bool` |
| `app_info` | — | `{ version, platform }` |
| `begin_browser_login` | — | opens the system browser for sign-in; the result arrives via deep link |
| `run_local_action` | `{ actionType, params }` (`linkedin.send_message`: `profile_url`, `recipient_name`, `message`) | `{ ok, detail }` |

Events to the dashboard: `mp://navigate` `{ path }` and `mp://set-pause` `{ paused }`.

`configure_client` only accepts the Memory Passport URL above (the downloaded connector is executable code). Client
types: `claude-code`, `claude-desktop`, `cursor`, `codex`, `omp`.
