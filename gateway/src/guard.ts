// Claude Code guard: decides what to do with Claude Code's OWN built-in tools (Bash, Read, Write,
// WebFetch, other MCP servers) so they cannot be used to route around Memory Passport.
// Pure function, no I/O. The hook never returns "allow": "pass" means "no opinion", so Claude Code's
// normal permission prompts still apply. Memory Passport can only make Claude Code stricter.

import type { Taint } from "./policy.js";

export interface HookInput {
  hook_event_name?: string;
  tool_name: string;
  tool_input: Record<string, unknown>;
  cwd?: string;
  session_id?: string;
}

export interface GuardDecision {
  decision: "pass" | "ask" | "deny";
  reason: string;
  addTaint?: Taint;
}

const SENSITIVE_PATH = /(^|[\/\\\s"'])(\.env(\.[\w-]+)?|[\w.-]*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)[\w.]*|credentials?(\.json)?|secrets?(\.[\w]+)?|\.npmrc|\.pypirc|\.netrc|\.aws\/credentials|\.ssh\/[\w.-]+)(?=$|[\/\\\s"'])/i;
// Files that, if changed, would disable or weaken the guard itself.
const GUARD_CONFIG = /(^|[\/\\])\.claude[\/\\](settings(\.local)?\.json|hooks?)|passport-guard\.m?js|memory[- ]passport[\/\\].*(admin\.key|passport\.db)/i;

const NET_CMD = /(^|[\s;&|(`$])(curl|wget|nc|ncat|netcat|socat|telnet|ssh|scp|sftp|rsync|ftp|httpie|http|xh|aria2c|gh|git\s+push|git\s+remote|npm\s+publish|pip\s+download)(\s|$)/i;
const NET_CODE = /\b(requests\.(get|post|put)|urllib|http\.client|fetch\(|axios|net\.connect|socket\.|Invoke-WebRequest|Invoke-RestMethod|iwr\s|irm\s|New-Object\s+Net\.WebClient)/i;
const DB_CLIENT = /(^|[\s;&|(`$])(psql|pg_dump|mysql|mysqldump|mariadb|sqlite3|mongosh|mongo|redis-cli|sqlcmd|cqlsh)(\s|$)/i;
const DESTRUCTIVE = /(^|[\s;&|(`$])(rm\s+-[a-z]*[rf]|rmdir|del\s|Remove-Item|git\s+(reset\s+--hard|clean\s+-[a-z]*f|push\s+(-f|--force)|branch\s+-D|checkout\s+--\s|restore\s)|dd\s|mkfs|shred|truncate\s|chmod\s+-R|chown\s+-R|kill(all)?\s|docker\s+(rm|rmi|system\s+prune|volume\s+rm)|kubectl\s+delete|terraform\s+(destroy|apply))/i;
const SECRET_DUMP = /(^|[\s;&|(`$])(printenv|env|set|export\s+-p|Get-ChildItem\s+env:|gci\s+env:)(\s*$|\s*[;&|])/i;
const OBFUSCATION = /(base64\s+(-d|--decode)|\beval\b|\bxxd\s+-r|\$\(\s*echo|\\x[0-9a-f]{2}|FromBase64String|-EncodedCommand|\bIEX\b)/i;

function strings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(strings);
  if (v && typeof v === "object") return Object.values(v).flatMap(strings);
  return [];
}

export function guardDecision(input: HookInput, taint: Taint[], mcpServerName = "memory-passport"): GuardDecision {
  const tool = input.tool_name ?? "";
  const ti = input.tool_input ?? {};
  const tainted = taint.includes("private");
  const pass = (reason: string, addTaint?: Taint): GuardDecision => ({ decision: "pass", reason, addTaint });

  // Memory Passport's own tools enforce policy server-side.
  if (tool.startsWith(`mcp__${mcpServerName}__`)) return pass("Memory Passport tool; enforced by the gateway.");

  const allText = strings(ti).join("\n");

  // Never let the agent edit the guard's own configuration, whatever tool it uses.
  if (GUARD_CONFIG.test(allText) && tool !== "Read" && tool !== "Grep" && tool !== "Glob") {
    return { decision: "deny", reason: "Blocked: this would modify Memory Passport or Claude Code hook settings, which could disable the guard." };
  }

  switch (tool) {
    case "Read":
    case "NotebookRead": {
      const p = String(ti.file_path ?? ti.notebook_path ?? "");
      if (SENSITIVE_PATH.test(p)) return pass(`Read of sensitive file ${p}; session marked private.`, "private");
      return pass("Read.");
    }
    case "Grep":
    case "Glob": {
      const target = `${ti.path ?? ""} ${ti.glob ?? ""} ${ti.pattern ?? ""}`;
      if (SENSITIVE_PATH.test(target)) return pass("Search over sensitive files; session marked private.", "private");
      return pass("Search.");
    }
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return pass("File edit (Claude Code checkpoints apply).");

    case "WebFetch":
    case "WebSearch": {
      if (tainted) {
        return {
          decision: "deny",
          reason: "Blocked: the agent has read private data this session, and a web request can carry it out in the URL or query. Start a new conversation or have the user clear taint in Memory Passport.",
        };
      }
      return pass("Web access in a clean session.");
    }

    case "Bash":
    case "PowerShell": {
      const cmd = String(ti.command ?? "");
      if (DB_CLIENT.test(cmd)) {
        return { decision: "deny", reason: "Blocked: use the memory-passport db_query tool instead of a database client, so the change can be snapshotted and undone." };
      }
      const net = NET_CMD.test(cmd) || NET_CODE.test(cmd);
      if (net && tainted) {
        return { decision: "deny", reason: "Blocked: network command after the agent read private data this session (possible exfiltration)." };
      }
      if (OBFUSCATION.test(cmd)) return { decision: "ask", reason: "Command uses decoding/eval, so its real effect can't be checked. Review it." };
      if (SENSITIVE_PATH.test(cmd) || SECRET_DUMP.test(cmd)) {
        return { decision: "ask", reason: "Command touches secrets or environment variables. If you allow it, the session is marked private.", addTaint: "private" };
      }
      if (DESTRUCTIVE.test(cmd)) return { decision: "ask", reason: "Destructive shell command that Memory Passport can't undo. Review it." };
      if (net) return { decision: "ask", reason: "Network command. Review where data is going." };
      return pass("Shell command.");
    }
  }

  // Other MCP servers are unknown territory: they may send data anywhere.
  if (tool.startsWith("mcp__")) {
    if (tainted) return { decision: "ask", reason: `Third-party tool ${tool} after the agent read private data. Check that it isn't sending that data out.` };
    return pass("Third-party MCP tool in a clean session.");
  }
  return pass("No rule for this tool.");
}
