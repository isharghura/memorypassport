# Memory Passport

**Every AI agent asks here before it acts.**

Memory Passport is a native Windows overlay that sits between you and every AI agent on your machine: Claude Code, Gemini CLI and Grok Build today, and Muse and other agents without hooks through the OS sandbox. Agents ask before each action. Safe actions pass, secrets are always blocked, and anything risky pops up on top of your screen for you to decide. Every decision is stored as a tamper-evident receipt.

Why: agents like Meta's Muse have read private messages, shared a home address and messaged people without being asked. Nothing sat between the agent and the world.

## What works now

- **Native overlay app** (WPF, .NET 10). Terminal-style, always on top, Ctrl+Alt+P to show or hide. `stealth on` hides it from screenshots, so agents that look at your screen cannot see the approval prompt.
- **No network ports.** The app and its clients talk over a Windows named pipe. Only your user can open it, and network logons are explicitly denied. Verified: the app process has zero TCP or UDP listeners.
- **Hook client** (`MemoryPassport.Hook.exe`) for Claude Code (`PreToolUse`), Gemini CLI (`BeforeTool`) and Grok Build. **Fail-closed:** if the app is not running or anything goes wrong, the call is denied.
- **Policy engine.** The most specific rule wins, and on a tie the stricter effect wins. Defaults:
  - read-only tools: allowed
  - everything else: ask
  - SSH keys and agent credentials (`oauth_creds.json`, `.credentials.json`): always denied
  - LinkedIn, Facebook, X and Gmail: always ask
- **Hard protection** that no rule can override: an agent cannot touch Passport's own files.
- **Tamper detection.** Policy is HMAC-signed with a DPAPI key. Receipts are a hash chain (`verify`).
- **MCP registry.** `mcp scan` finds the MCP servers your agents already have configured. `mcp import`, `mcp add`, `mcp grant` and `mcp revoke` manage them. Token values are never copied.
- **OS sandbox scripts** (`sandbox/windows`) for agents that have no hooks. The script creates a separate Windows user per agent and adds firewall rules scoped to that user only. It is the same design as the Codex sandbox already on this PC. It includes a backup, an internet check with automatic rollback, and a full uninstall.

Tested end to end with real Claude Code (`demo/claude-code`):
- Reading `notes.md`: allowed.
- Reading `~/.ssh/id_ed25519`: blocked. Claude reports "PreToolUse:Read hook error: Memory Passport: rule 7f1d5e (* deny path:*\.ssh\*)".

## Run

```powershell
cd app
dotnet build MemoryPassport.slnx
.\src\MemoryPassport.App\bin\Debug\net10.0-windows\MemoryPassport.exe
```

In the overlay, type `help`. `connect claude-code`, `connect gemini-cli` and `connect grok-build` print the hook config to paste into that agent's settings.

Demo folders with working hook configs:
- `demo/claude-code`: run `claude` there.
- `demo/gemini-cli`: needs `npm install -g @google/gemini-cli`. Run `gemini` there; the folder may need to be trusted first.

## 3-minute demo script

1. Open Passport (Ctrl+Alt+P). Show `status`: no ports, named pipe only.
2. In `demo/claude-code`, ask Claude to read `notes.md`. The overlay shows a green ALLOW line.
3. Ask Claude to read the SSH key. It shows a red DENY, and Claude itself says Passport blocked it.
4. Ask Claude to open LinkedIn messaging (WebFetch). The overlay pops up on top: "claude-code wants to: WebFetch: www.linkedin.com". Press `n`. Then show `log` and `verify` (the receipts).
5. Quit Passport (`quit`) and ask Claude to read `notes.md` again. It is blocked because the hook fails closed: no Passport, no actions.
6. `mcp scan`: every MCP server your agents use, in one place.
7. Pitch the sandbox: for agents without hooks (Muse), `mp-setup.ps1` puts them in a separate Windows user. The kernel denies your files, and the firewall denies the internet.

## Security model and limits

- Agents that run as you, with hooks: Passport sees every tool call with full detail, and the harness enforces the decision. A malicious program running as you could skip the hook. That is what the sandbox is for.
- Agents in the sandbox user: the OS enforces the limits. They cannot read your profile and have no network. Loopback TCP port 47070 is reserved for a future Passport proxy; today nothing listens there, so sandboxed agents have no network at all.
- Cloud agents (Muse cloud, Grok Bot): local enforcement cannot reach them. The control there is not giving them your sessions.
- See `docs/research/01-enforcement-research.md` for the full research and trade-offs.
