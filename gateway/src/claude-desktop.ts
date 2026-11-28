// Connect the Claude desktop app to Memory Passport by adding an entry to its config file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface BridgeCommand {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export function claudeDesktopConfigPath() {
  if (process.env.PASSPORT_CLAUDE_CONFIG) return process.env.PASSPORT_CLAUDE_CONFIG;
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json");
  return path.join(os.homedir(), ".config", "Claude", "claude_desktop_config.json");
}

export function desktopEntry(bridge: BridgeCommand, url: string, token: string) {
  return { command: bridge.command, args: bridge.args, env: { ...(bridge.env ?? {}), PASSPORT_URL: url, PASSPORT_TOKEN: token } };
}

export function claudeDesktopStatus() {
  const file = claudeDesktopConfigPath();
  try {
    const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    return { file, installed: fs.existsSync(path.dirname(file)), connected: !!cfg?.mcpServers?.["memory-passport"] };
  } catch {
    return { file, installed: fs.existsSync(path.dirname(file)), connected: false };
  }
}

/** Adds or updates the "memory-passport" server, keeping everything else. Backs up the old file first. */
export function connectClaudeDesktop(entry: ReturnType<typeof desktopEntry>) {
  const file = claudeDesktopConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let cfg: any = {};
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, "utf8");
    try {
      cfg = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      throw new Error(`Claude's settings file isn't valid JSON, so it wasn't changed: ${file}`);
    }
    fs.writeFileSync(`${file}.before-memory-passport.bak`, raw);
  }
  cfg.mcpServers = { ...(cfg.mcpServers ?? {}), "memory-passport": entry };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  return file;
}
