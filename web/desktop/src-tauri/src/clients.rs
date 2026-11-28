//! Detects local MCP-capable AI apps and adds/removes only our `memory-passport` server entry in their configs.
//! Every write is non-destructive: unrelated servers and settings are preserved, the original file is backed up
//! once to `<file>.memory-passport.bak`, and files are replaced atomically with their original permissions.

use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use toml_edit::{Array, DocumentMut, InlineTable, Item, Table};

pub const SERVER_NAME: &str = "memory-passport";
pub const KEYCHAIN_SERVICE: &str = "memory-passport";
/// The only gateway the app will configure clients for (the downloaded connector is executable code).
pub const ALLOWED_BASE_URL: &str = "https://memory-passport-f1fb5efc.base44.app";
const BUNDLED_CONNECTOR: &[u8] = include_bytes!("../../../public/connector/memory-passport-mcp.mjs");

pub const CLIENT_TYPES: [&str; 5] = ["claude-code", "claude-desktop", "cursor", "codex", "omp"];

#[derive(Debug, Serialize, Clone)]
pub struct ClientInfo {
    pub client_type: String,
    pub name: String,
    pub installed: bool,
    pub configured: bool,
    pub config_path: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ConfigureResult {
    pub ok: bool,
    pub message: String,
    pub config_path: Option<String>,
}

impl ConfigureResult {
    fn ok(message: impl Into<String>, path: &Path) -> Self {
        Self { ok: true, message: message.into(), config_path: Some(path.display().to_string()) }
    }
    pub fn err(message: impl Into<String>, path: Option<&Path>) -> Self {
        Self { ok: false, message: message.into(), config_path: path.map(|p| p.display().to_string()) }
    }
}

/// How a client stores its MCP servers.
#[derive(Debug, Clone, Copy, PartialEq)]
enum ConfigKind {
    /// `{"mcpServers": {...}}` JSON; `stdio_type` adds `"type": "stdio"` to our entry.
    Json { stdio_type: bool },
    /// Codex `config.toml` with `[mcp_servers.<name>]` tables.
    CodexToml,
}

struct ClientSpec {
    client_type: &'static str,
    name: &'static str,
    config_rel: &'static str,
    kind: ConfigKind,
}

fn spec(client_type: &str) -> Option<ClientSpec> {
    let s = match client_type {
        "claude-code" => ClientSpec {
            client_type: "claude-code",
            name: "Claude Code",
            config_rel: ".claude.json",
            kind: ConfigKind::Json { stdio_type: true },
        },
        "claude-desktop" => ClientSpec {
            client_type: "claude-desktop",
            name: "Claude Desktop",
            config_rel: "Library/Application Support/Claude/claude_desktop_config.json",
            kind: ConfigKind::Json { stdio_type: false },
        },
        "cursor" => ClientSpec {
            client_type: "cursor",
            name: "Cursor",
            config_rel: ".cursor/mcp.json",
            kind: ConfigKind::Json { stdio_type: false },
        },
        "codex" => ClientSpec {
            client_type: "codex",
            name: "Codex",
            config_rel: ".codex/config.toml",
            kind: ConfigKind::CodexToml,
        },
        "omp" => ClientSpec {
            client_type: "omp",
            name: "Oh My Pi (omp)",
            config_rel: ".omp/agent/mcp.json",
            kind: ConfigKind::Json { stdio_type: true },
        },
        _ => return None,
    };
    Some(s)
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "Could not determine your home folder.".to_string())
}

// ---------------------------------------------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------------------------------------------

pub fn detect_clients() -> Result<Vec<ClientInfo>, String> {
    let home = home()?;
    let claude_cli = find_executable("claude", &home).is_some();
    Ok(detect_in(&home, claude_cli, Path::new("/Applications")))
}

/// Pure detection against a given home folder (testable).
pub fn detect_in(home: &Path, claude_cli_found: bool, applications: &Path) -> Vec<ClientInfo> {
    CLIENT_TYPES
        .iter()
        .filter_map(|t| spec(t))
        .map(|s| {
            let config_path = home.join(s.config_rel);
            let installed = match s.client_type {
                "claude-code" => claude_cli_found || config_path.exists(),
                "claude-desktop" => {
                    applications.join("Claude.app").exists() || config_path.parent().is_some_and(Path::exists)
                }
                "cursor" => home.join(".cursor").exists() || applications.join("Cursor.app").exists(),
                "codex" => home.join(".codex").exists(),
                "omp" => home.join(".omp").exists(),
                _ => false,
            };
            let configured = is_configured(&config_path, s.kind);
            ClientInfo {
                client_type: s.client_type.to_string(),
                name: s.name.to_string(),
                installed,
                configured,
                config_path: config_path.display().to_string(),
            }
        })
        .collect()
}

fn is_configured(path: &Path, kind: ConfigKind) -> bool {
    let Ok(text) = fs::read_to_string(path) else { return false };
    match kind {
        ConfigKind::Json { .. } => serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| v.get("mcpServers").and_then(|s| s.get(SERVER_NAME)).map(|_| ()))
            .is_some(),
        ConfigKind::CodexToml => text
            .parse::<DocumentMut>()
            .ok()
            .and_then(|d| d.get("mcp_servers").and_then(|s| s.get(SERVER_NAME)).map(|_| ()))
            .is_some(),
    }
}

// ---------------------------------------------------------------------------------------------------------------
// Configure / unconfigure
// ---------------------------------------------------------------------------------------------------------------

/// The server launch description we write into client configs. The token itself never appears here: the connector
/// reads it from the macOS Keychain via `MEMORY_PASSPORT_TOKEN_KEYCHAIN`.
#[derive(Debug, Clone)]
pub struct ServerEntry {
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

impl ServerEntry {
    fn new(node: &Path, script: &Path, client_type: &str, base_url: &str) -> Self {
        Self {
            command: node.display().to_string(),
            args: vec![script.display().to_string()],
            env: vec![
                ("MEMORY_PASSPORT_TOKEN_KEYCHAIN".into(), client_type.into()),
                ("MEMORY_PASSPORT_URL".into(), base_url.into()),
            ],
        }
    }

    fn to_json(&self, stdio_type: bool) -> Value {
        let mut env = Map::new();
        for (k, v) in &self.env {
            env.insert(k.clone(), Value::String(v.clone()));
        }
        let mut obj = Map::new();
        if stdio_type {
            obj.insert("type".into(), json!("stdio"));
        }
        obj.insert("command".into(), json!(self.command));
        obj.insert("args".into(), json!(self.args));
        obj.insert("env".into(), Value::Object(env));
        Value::Object(obj)
    }
}

pub fn configure_client(client_type: &str, token: &str, base_url: &str) -> ConfigureResult {
    match configure_inner(client_type, token, base_url) {
        Ok(r) => r,
        Err(e) => ConfigureResult::err(e, None),
    }
}

fn configure_inner(client_type: &str, token: &str, base_url: &str) -> Result<ConfigureResult, String> {
    let s = spec(client_type).ok_or_else(|| format!("Unknown AI app \"{client_type}\"."))?;
    let token = token.trim();
    if token.is_empty() || token.len() > 512 || token.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("The connection token is missing or malformed. Create a new connection and try again.".into());
    }
    let base_url = validate_base_url(base_url)?;
    let home = home()?;
    let config_path = home.join(s.config_rel);

    let node = find_node(&home).ok_or_else(|| {
        "Node.js 18+ was not found (looked in /opt/homebrew/bin, /usr/local/bin and your shell PATH). Install Node.js from nodejs.org, then try again.".to_string()
    })?;
    let script = install_connector(&home, &base_url)?;

    crate::keychain::set_token(client_type, token)?;

    let entry = ServerEntry::new(&node, &script, client_type, &base_url);
    let restart = match client_type {
        "claude-desktop" => " Quit and reopen Claude Desktop to load it.",
        "cursor" => " Restart Cursor (or reload MCP servers) to load it.",
        "codex" | "claude-code" | "omp" => " Start a new session to load it.",
        _ => "",
    };

    if client_type == "claude-code" {
        if let Some(claude) = find_executable("claude", &home) {
            configure_claude_cli(&claude, &node, &entry)?;
            return Ok(ConfigureResult::ok(
                format!("Added Memory Passport to Claude Code (user scope).{restart}"),
                &config_path,
            ));
        }
        // No CLI found: fall back to editing ~/.claude.json directly (same structure the CLI writes).
    }

    match s.kind {
        ConfigKind::Json { stdio_type } => upsert_json_server(&config_path, entry.to_json(stdio_type))?,
        ConfigKind::CodexToml => upsert_toml_server(&config_path, &entry)?,
    }
    Ok(ConfigureResult::ok(format!("Added Memory Passport to {}.{restart}", s.name), &config_path))
}

pub fn unconfigure_client(client_type: &str) -> ConfigureResult {
    match unconfigure_inner(client_type) {
        Ok(r) => r,
        Err(e) => ConfigureResult::err(e, None),
    }
}

fn unconfigure_inner(client_type: &str) -> Result<ConfigureResult, String> {
    let s = spec(client_type).ok_or_else(|| format!("Unknown AI app \"{client_type}\"."))?;
    let home = home()?;
    let config_path = home.join(s.config_rel);

    let mut removed = false;
    if client_type == "claude-code" {
        if let Some(claude) = find_executable("claude", &home) {
            let node_dir = find_node(&home).and_then(|n| n.parent().map(Path::to_path_buf));
            let out = Command::new(&claude)
                .args(["mcp", "remove", SERVER_NAME, "--scope", "user"])
                .env("PATH", gui_path(node_dir.as_deref()))
                .output()
                .map_err(|e| format!("Could not run the Claude Code CLI: {e}"))?;
            removed = out.status.success();
        }
    }
    if !removed {
        removed = match s.kind {
            ConfigKind::Json { .. } => remove_json_server(&config_path)?,
            ConfigKind::CodexToml => remove_toml_server(&config_path)?,
        };
    }
    crate::keychain::delete_token(client_type)?;
    let msg = if removed {
        format!("Removed Memory Passport from {}. Other servers and settings were left untouched.", s.name)
    } else {
        format!("Memory Passport was not configured in {}; nothing to remove.", s.name)
    };
    Ok(ConfigureResult::ok(msg, &config_path))
}

pub fn validate_base_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.eq_ignore_ascii_case(ALLOWED_BASE_URL) {
        Ok(ALLOWED_BASE_URL.to_string())
    } else {
        Err(format!("Refusing to configure an unknown Memory Passport URL ({trimmed}). Expected {ALLOWED_BASE_URL}."))
    }
}

// ---------------------------------------------------------------------------------------------------------------
// JSON configs
// ---------------------------------------------------------------------------------------------------------------

fn read_json_root(path: &Path) -> Result<Map<String, Value>, String> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    if text.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err(format!("{} is not a JSON object; left it unchanged.", path.display())),
        Err(e) => Err(format!("{} is not valid JSON ({e}); left it unchanged. Fix it and try again.", path.display())),
    }
}

/// Inserts or replaces only `mcpServers["memory-passport"]`.
pub fn upsert_json_server(path: &Path, entry: Value) -> Result<(), String> {
    let mut root = read_json_root(path)?;
    let servers = root.entry("mcpServers").or_insert_with(|| Value::Object(Map::new()));
    let Value::Object(servers) = servers else {
        return Err(format!("\"mcpServers\" in {} is not an object; left it unchanged.", path.display()));
    };
    servers.insert(SERVER_NAME.to_string(), entry);
    let text = serde_json::to_string_pretty(&Value::Object(root)).map_err(|e| e.to_string())? + "\n";
    write_config(path, &text)
}

/// Removes only `mcpServers["memory-passport"]`. Returns whether it was present.
pub fn remove_json_server(path: &Path) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    let mut root = read_json_root(path)?;
    let removed = match root.get_mut("mcpServers") {
        Some(Value::Object(servers)) => servers.shift_remove(SERVER_NAME).is_some(),
        _ => false,
    };
    if removed {
        let text = serde_json::to_string_pretty(&Value::Object(root)).map_err(|e| e.to_string())? + "\n";
        write_config(path, &text)?;
    }
    Ok(removed)
}

// ---------------------------------------------------------------------------------------------------------------
// Codex TOML
// ---------------------------------------------------------------------------------------------------------------

fn read_toml(path: &Path) -> Result<DocumentMut, String> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    text.parse::<DocumentMut>()
        .map_err(|e| format!("{} is not valid TOML ({e}); left it unchanged. Fix it and try again.", path.display()))
}

/// Sets only `[mcp_servers.memory-passport]`; every other table, key and comment is kept as written.
pub fn upsert_toml_server(path: &Path, entry: &ServerEntry) -> Result<(), String> {
    let mut doc = read_toml(path)?;
    if !doc.contains_key("mcp_servers") {
        let mut t = Table::new();
        t.set_implicit(true);
        doc.insert("mcp_servers", Item::Table(t));
    }
    let servers = doc["mcp_servers"]
        .as_table_like_mut()
        .ok_or_else(|| format!("\"mcp_servers\" in {} is not a table; left it unchanged.", path.display()))?;

    let mut server = Table::new();
    server.insert("command", toml_edit::value(entry.command.as_str()));
    let mut args = Array::new();
    for a in &entry.args {
        args.push(a.as_str());
    }
    server.insert("args", toml_edit::value(args));
    let mut env = InlineTable::new();
    for (k, v) in &entry.env {
        env.insert(k, v.as_str().into());
    }
    server.insert("env", toml_edit::value(env));
    servers.insert(SERVER_NAME, Item::Table(server));
    write_config(path, &doc.to_string())
}

pub fn remove_toml_server(path: &Path) -> Result<bool, String> {
    if !path.exists() {
        return Ok(false);
    }
    let mut doc = read_toml(path)?;
    let removed = doc
        .get_mut("mcp_servers")
        .and_then(Item::as_table_like_mut)
        .and_then(|t| t.remove(SERVER_NAME))
        .is_some();
    if removed {
        write_config(path, &doc.to_string())?;
    }
    Ok(removed)
}

// ---------------------------------------------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------------------------------------------

/// Backs up the original once, then atomically replaces the file, keeping its permissions.
fn write_config(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    }
    let existing_perms = fs::metadata(path).ok().map(|m| m.permissions());
    if existing_perms.is_some() {
        let backup = backup_path(path);
        if !backup.exists() {
            fs::copy(path, &backup).map_err(|e| format!("Could not back up {}: {e}", path.display()))?;
        }
    }
    let tmp = path.with_extension("memory-passport.tmp");
    fs::write(&tmp, contents).map_err(|e| format!("Could not write {}: {e}", tmp.display()))?;
    if let Some(perms) = existing_perms {
        let _ = fs::set_permissions(&tmp, perms);
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Could not update {}: {e}", path.display())
    })
}

pub fn backup_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".memory-passport.bak");
    PathBuf::from(s)
}

/// Downloads the connector from the gateway, falling back to the copy bundled in the app.
fn install_connector(home: &Path, base_url: &str) -> Result<PathBuf, String> {
    let dir = home.join(".memory-passport");
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let dest = dir.join("memory-passport-mcp.mjs");
    let tmp = dir.join("memory-passport-mcp.mjs.download");
    let url = format!("{base_url}/connector/memory-passport-mcp.mjs");
    let downloaded = Command::new("/usr/bin/curl")
        .args(["-fsSL", "--proto", "=https", "--max-time", "30", "-o"])
        .arg(&tmp)
        .arg(&url)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
        && fs::read(&tmp).is_ok_and(|b| looks_like_connector(&b));
    if downloaded {
        fs::rename(&tmp, &dest).map_err(|e| format!("Could not install the connector: {e}"))?;
    } else {
        let _ = fs::remove_file(&tmp);
        fs::write(&dest, BUNDLED_CONNECTOR).map_err(|e| format!("Could not install the connector: {e}"))?;
    }
    Ok(dest)
}

fn looks_like_connector(bytes: &[u8]) -> bool {
    bytes.len() > 1024
        && bytes.starts_with(b"#!/usr/bin/env node")
        && bytes.windows(b"MEMORY_PASSPORT_TOKEN".len()).any(|w| w == b"MEMORY_PASSPORT_TOKEN")
}

/// GUI apps don't inherit the shell PATH, so resolve `node` to an absolute path.
pub fn find_node(home: &Path) -> Option<PathBuf> {
    find_executable("node", home)
}

fn find_executable(name: &str, home: &Path) -> Option<PathBuf> {
    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/bin").join(name),
        PathBuf::from("/usr/local/bin").join(name),
    ];
    if name == "claude" {
        candidates.push(home.join(".local/bin/claude"));
        candidates.push(home.join(".claude/local/claude"));
    }
    if let Some(p) = candidates.into_iter().find(|p| is_executable(p)) {
        return Some(p);
    }
    // Ask the user's login shell (picks up nvm/fnm/volta PATH setup), then plain `which`.
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let from_shell = Command::new(&shell)
        .args(["-lc", &format!("command -v {name}")])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .and_then(|s| s.lines().last().map(|l| PathBuf::from(l.trim())))
        .filter(|p| p.is_absolute() && is_executable(p));
    from_shell.or_else(|| {
        Command::new("/usr/bin/which")
            .arg(name)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .map(|s| PathBuf::from(s.trim()))
            .filter(|p| p.is_absolute() && is_executable(p))
    })
}

fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(p).is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn gui_path(node_dir: Option<&Path>) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(d) = node_dir {
        parts.push(d.display().to_string());
    }
    parts.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(String::from));
    parts.join(":")
}

fn configure_claude_cli(claude: &Path, node: &Path, entry: &ServerEntry) -> Result<(), String> {
    let path = gui_path(node.parent());
    // Replace any previous entry; failure just means there was none.
    let _ = Command::new(claude)
        .args(["mcp", "remove", SERVER_NAME, "--scope", "user"])
        .env("PATH", &path)
        .output();
    let mut cmd = Command::new(claude);
    cmd.args(["mcp", "add", SERVER_NAME, "--scope", "user"]);
    for (k, v) in &entry.env {
        cmd.arg("-e").arg(format!("{k}={v}"));
    }
    cmd.arg("--").arg(&entry.command).args(&entry.args).env("PATH", &path);
    let out = cmd.output().map_err(|e| format!("Could not run the Claude Code CLI: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&out.stderr);
        Err(format!("`claude mcp add` failed: {}", stderr.trim()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mp-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn entry(client: &str) -> ServerEntry {
        ServerEntry::new(
            Path::new("/opt/homebrew/bin/node"),
            Path::new("/Users/me/.memory-passport/memory-passport-mcp.mjs"),
            client,
            ALLOWED_BASE_URL,
        )
    }

    #[test]
    fn json_merge_preserves_other_servers_and_settings() {
        let dir = tmpdir("json");
        let path = dir.join("claude_desktop_config.json");
        let original = r#"{
  "globalShortcut": "Alt+Space",
  "mcpServers": {
    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] },
    "memory-passport": { "command": "old", "env": { "MEMORY_PASSPORT_TOKEN": "mp_plaintext_old" } }
  },
  "preferences": { "theme": "dark" }
}"#;
        fs::write(&path, original).unwrap();

        upsert_json_server(&path, entry("claude-desktop").to_json(false)).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["globalShortcut"], "Alt+Space");
        assert_eq!(v["preferences"]["theme"], "dark");
        assert_eq!(v["mcpServers"]["filesystem"]["command"], "npx");
        assert_eq!(v["mcpServers"]["filesystem"]["args"][2], "/tmp");
        let mp = &v["mcpServers"]["memory-passport"];
        assert_eq!(mp["command"], "/opt/homebrew/bin/node");
        assert_eq!(mp["env"]["MEMORY_PASSPORT_TOKEN_KEYCHAIN"], "claude-desktop");
        assert_eq!(mp["env"]["MEMORY_PASSPORT_URL"], ALLOWED_BASE_URL);
        assert!(mp["env"].get("MEMORY_PASSPORT_TOKEN").is_none(), "plaintext token must be replaced");
        assert!(mp.get("type").is_none());
        // Key order of the original document is kept.
        let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["globalShortcut", "mcpServers", "preferences"]);
        // Backup holds the untouched original and is written only once.
        assert_eq!(fs::read_to_string(backup_path(&path)).unwrap(), original);
        upsert_json_server(&path, entry("claude-desktop").to_json(false)).unwrap();
        assert_eq!(fs::read_to_string(backup_path(&path)).unwrap(), original);

        assert!(is_configured(&path, ConfigKind::Json { stdio_type: false }));
        assert!(remove_json_server(&path).unwrap());
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert!(v["mcpServers"].get("memory-passport").is_none());
        assert_eq!(v["mcpServers"]["filesystem"]["command"], "npx");
        assert_eq!(v["preferences"]["theme"], "dark");
        assert!(!remove_json_server(&path).unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn json_creates_missing_file_and_rejects_invalid_json() {
        let dir = tmpdir("json-new");
        let path = dir.join("nested/mcp.json");
        upsert_json_server(&path, entry("omp").to_json(true)).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["mcpServers"]["memory-passport"]["type"], "stdio");
        assert!(!backup_path(&path).exists());

        let bad = dir.join("bad.json");
        fs::write(&bad, "{ not json").unwrap();
        assert!(upsert_json_server(&bad, entry("cursor").to_json(false)).is_err());
        assert_eq!(fs::read_to_string(&bad).unwrap(), "{ not json");

        let wrong = dir.join("wrong.json");
        fs::write(&wrong, r#"{"mcpServers": []}"#).unwrap();
        assert!(upsert_json_server(&wrong, entry("cursor").to_json(false)).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn json_write_keeps_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmpdir("perms");
        let path = dir.join("c.json");
        fs::write(&path, "{}").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        upsert_json_server(&path, entry("cursor").to_json(false)).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn toml_merge_preserves_other_tables_and_comments() {
        let dir = tmpdir("toml");
        let path = dir.join("config.toml");
        let original = r#"# my codex config
model = "gpt-5"

[desktop]
theme = "dark" # keep me

[mcp_servers.context7]
command = "npx"
args = ["-y", "@upstash/context7-mcp"]

[plugins."browser@openai-bundled"]
enabled = true
"#;
        fs::write(&path, original).unwrap();
        upsert_toml_server(&path, &entry("codex")).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        for line in original.lines() {
            assert!(text.contains(line), "existing line {line:?} must be kept verbatim:\n{text}");
        }
        let doc: DocumentMut = text.parse().unwrap();
        assert_eq!(doc["model"].as_str(), Some("gpt-5"));
        assert_eq!(doc["mcp_servers"]["context7"]["command"].as_str(), Some("npx"));
        let mp = &doc["mcp_servers"]["memory-passport"];
        assert_eq!(mp["command"].as_str(), Some("/opt/homebrew/bin/node"));
        assert_eq!(mp["env"]["MEMORY_PASSPORT_TOKEN_KEYCHAIN"].as_str(), Some("codex"));
        assert!(text.contains("[mcp_servers.memory-passport]"));
        assert_eq!(fs::read_to_string(backup_path(&path)).unwrap(), original);

        // Re-running replaces, not duplicates.
        upsert_toml_server(&path, &entry("codex")).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap().matches("[mcp_servers.memory-passport]").count(), 1);
        assert!(is_configured(&path, ConfigKind::CodexToml));

        assert!(remove_toml_server(&path).unwrap());
        let text = fs::read_to_string(&path).unwrap();
        assert_eq!(text, original, "removing our entry must restore the original file exactly");
        assert!(text.contains("theme = \"dark\" # keep me"));
        assert!(text.contains("[mcp_servers.context7]"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn toml_creates_file_without_empty_parent_table() {
        let dir = tmpdir("toml-new");
        let path = dir.join(".codex/config.toml");
        upsert_toml_server(&path, &entry("codex")).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains("[mcp_servers]\n"), "{text}");
        assert!(text.contains("[mcp_servers.memory-passport]"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn detect_reports_installed_and_configured() {
        let home = tmpdir("detect");
        let apps = home.join("Applications");
        fs::create_dir_all(apps.join("Claude.app")).unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(home.join(".omp/agent")).unwrap();
        upsert_json_server(&home.join(".omp/agent/mcp.json"), entry("omp").to_json(true)).unwrap();

        let found = detect_in(&home, false, &apps);
        let get = |t: &str| found.iter().find(|c| c.client_type == t).unwrap().clone();
        assert!(get("claude-desktop").installed && !get("claude-desktop").configured);
        assert!(get("codex").installed && !get("codex").configured);
        assert!(get("omp").installed && get("omp").configured);
        assert!(!get("cursor").installed);
        assert!(!get("claude-code").installed);
        assert!(detect_in(&home, true, &apps).iter().any(|c| c.client_type == "claude-code" && c.installed));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn base_url_is_pinned() {
        assert_eq!(validate_base_url("https://memory-passport-f1fb5efc.base44.app/").unwrap(), ALLOWED_BASE_URL);
        assert!(validate_base_url("https://evil.example").is_err());
        assert!(validate_base_url("http://memory-passport-f1fb5efc.base44.app").is_err());
    }

    #[test]
    fn bundled_connector_supports_keychain() {
        assert!(looks_like_connector(BUNDLED_CONNECTOR));
        assert!(String::from_utf8_lossy(BUNDLED_CONNECTOR).contains("MEMORY_PASSPORT_TOKEN_KEYCHAIN"));
    }

    /// Full configure → connector start → unconfigure under a temporary HOME. Uses the real login Keychain
    /// (accounts `codex`, `claude-desktop`), the network (connector download) and node, so run it on request only:
    /// `cargo test -- --ignored end_to_end --test-threads=1`.
    #[test]
    #[ignore]
    fn end_to_end_configure_with_fake_home() {
        let home = tmpdir("e2e-home");
        // `security` locates the login keychain via $HOME; keep pointing it at the real one.
        let real_home = dirs::home_dir().unwrap();
        fs::create_dir_all(home.join("Library")).unwrap();
        std::os::unix::fs::symlink(real_home.join("Library/Keychains"), home.join("Library/Keychains")).unwrap();
        std::env::set_var("HOME", &home);
        let codex_cfg = home.join(".codex/config.toml");
        fs::create_dir_all(codex_cfg.parent().unwrap()).unwrap();
        fs::write(&codex_cfg, "model = \"gpt-5\"\n\n[mcp_servers.context7]\ncommand = \"npx\"\n").unwrap();

        let r = configure_client("codex", "mp_e2e_fake_token", "https://memory-passport-f1fb5efc.base44.app/");
        assert!(r.ok, "{}", r.message);
        let r2 = configure_client("claude-desktop", "mp_e2e_fake_token2", ALLOWED_BASE_URL);
        assert!(r2.ok, "{}", r2.message);
        let text = fs::read_to_string(&codex_cfg).unwrap();
        assert!(text.contains("[mcp_servers.context7]") && text.contains("model = \"gpt-5\""));
        assert!(!text.contains("mp_e2e_fake_token"), "token must not be written to the config");
        let script = home.join(".memory-passport/memory-passport-mcp.mjs");
        assert!(looks_like_connector(&fs::read(&script).unwrap()));
        let found = detect_in(&home, false, Path::new("/nonexistent"));
        assert!(found.iter().any(|c| c.client_type == "codex" && c.configured));
        assert!(found.iter().any(|c| c.client_type == "claude-desktop" && c.configured));

        // The connector resolves the keychain token and reaches the gateway (fake token → unauthorized).
        let doc: DocumentMut = text.parse().unwrap();
        let srv = &doc["mcp_servers"]["memory-passport"];
        let mut child = Command::new(srv["command"].as_str().unwrap())
            .arg(srv["args"].as_array().unwrap().get(0).unwrap().as_str().unwrap())
            .env_remove("MEMORY_PASSPORT_TOKEN")
            .env("MEMORY_PASSPORT_TOKEN_KEYCHAIN", "codex")
            .env("MEMORY_PASSPORT_URL", ALLOWED_BASE_URL)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        {
            use std::io::Write;
            let mut stdin = child.stdin.take().unwrap();
            stdin.write_all(concat!(
                r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}"#, "\n",
                r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, "\n",
                r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_context","arguments":{}}}"#, "\n",
            ).as_bytes()).unwrap();
            std::thread::sleep(std::time::Duration::from_secs(8));
        }
        let _ = child.kill();
        let out = child.wait_with_output().unwrap();
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(stdout.contains("\"id\":2"), "no tool response; stderr: {}", String::from_utf8_lossy(&out.stderr));
        assert!(stdout.contains("unauthorized"), "{stdout}");

        let u = unconfigure_client("codex");
        assert!(u.ok, "{}", u.message);
        assert!(unconfigure_client("claude-desktop").ok);
        assert_eq!(fs::read_to_string(&codex_cfg).unwrap(), "model = \"gpt-5\"\n\n[mcp_servers.context7]\ncommand = \"npx\"\n");
        for acct in ["codex", "claude-desktop"] {
            let st = Command::new("/usr/bin/security")
                .args(["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", acct])
                .output()
                .unwrap();
            assert!(!st.status.success(), "keychain item {acct} should be deleted");
        }
        let _ = fs::remove_dir_all(&home);
    }
}
