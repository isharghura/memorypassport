# Memory Passport

**Every AI agent asks here before it acts.**

Memory Passport is a native Windows app that sits between you and every AI agent on your computer: Claude Code, Gemini CLI and Grok Build connect directly; Muse and any other app run inside the Safe box. Safe actions pass. Passwords and keys are always blocked. Anything risky pops up on top of your screen for you to decide. Every decision is kept as a receipt that cannot be silently edited.

Why: agents like Meta's Muse have read private messages, shared a home address and messaged people without being asked. Nothing sat between the agent and the world.

## Repository layout

| Path | What |
|---|---|
| `app/` | Windows desktop app (C# / .NET 10, WPF): the agent firewall, approval pop-ups, presets, receipts, MCP registry |
| `sandbox/windows/` | Safe box: separate Windows account + per-user firewall rules (PowerShell) |
| `web/` | Web side by Ishar: public landing page, React dashboard, Base44 backend, MCP connector and the macOS (Tauri) app. See `web/README.md` |
| `demo/` | Ready-made Claude Code and Gemini CLI folders wired to Passport |
| `docs/research/` | Enforcement research: OS, harness and credential layers |

## The app

A terminal-style window that stays on top (Ctrl+Alt+P, or the tray icon). It is made for people who do not know how agents work. Sections:

- **home**: protection status, today's allowed, blocked and asked counts, your agents with their logos, and the last actions.
- **agents**: Claude Code, Gemini CLI, Grok Build and Meta Muse.
  - Claude Code and Gemini CLI: `[ connect ]` adds the Passport hook to the agent's settings file. A backup is made first, and `[ disconnect ]` removes only what Passport added.
  - Grok Build: `[ copy setup ]` copies the config to paste by hand.
  - Muse: points to the Safe box.
- **permissions**: plain-language presets with Allow, Ask me and Block for each line: read files, change files, delete files, run commands, browse the web, send messages or post as you, spend money, install software, connected tools (MCP), and anything else. Levels: Relaxed, Balanced and Strict.
  - Always blocked, whatever any rule says: your passwords and keys (SSH, AI logins, cloud keys, browser passwords, `.env`) and Passport's own files.
- **custom rules**: "When [agent] wants to [open a website / touch a file / run a command / use a tool] matching [...] then [Allow / Ask / Block]". `[ ? test it ]` shows what Passport would decide right now.
- **connections**: finds the MCP servers your agents already use (read-only; tokens are never copied) and registers them. A server is off for every agent until you switch it on for that agent, and that switch is enforced on the agent's tool calls.
- **activity**: every decision with its receipt, filters, and `[ verify receipts ]` to check the hash chain.
- **safe box**: install or uninstall the sandbox, run a safety test (a fake rogue agent tries to escape), open PowerShell or any program inside the box, and see the known gaps.
- **terminal**: the command line (`help`).

When an agent asks, a card shows the agent's logo, what it wants in plain words ("run a command that reaches www.linkedin.com"), the technical detail, a countdown, and [y] allow once, [a] always allow, [n] block, [d] always block. With no answer in 120 s, the action is blocked.

## Security properties

- **No network ports.** The app, the hook and the gateway talk over a Windows named pipe. Only your user can open it, and network logons are denied. Verified: the app has zero TCP or UDP listeners.
- **Fail-closed.** If Passport is closed, crashes or does not answer, the hook denies. Claude Code's hook entry also uses `onFailure: block`.
- **Query-only pipe.** Agents can ask for a decision; they can never change policy. Policy changes happen only in the UI.
- **Capabilities are derived inside the app** from the raw tool call: tool name, command, file paths, and every web address found in any argument. That is how a `curl` to linkedin.com from a shell command is caught.
- **"Always" answers create exact rules**, so approving `rm *.txt` once never turns into a wildcard.
- **Tamper detection.** The policy is HMAC-signed with a DPAPI-protected key; a modified or corrupt file is quarantined and safe defaults load. Receipts form a hash chain.

## The Safe box (OS-level, not a wrapper)

`sandbox/windows/` creates a hidden standard Windows account and three firewall rules that apply **only to that account**. It is the same design as the Codex sandbox (`CodexSandboxOffline`). Windows enforces it: the agent cannot ask its way around it.

Setup:
- exports a firewall backup first
- verifies each rule is scoped to the box account
- checks that your own internet still works, and rolls everything back if not
- `mp-uninstall.ps1` removes all of it

Measured on the dev laptop (Windows 11 Home) with a fake rogue agent running as the box account:

| Check | Result |
|---|---|
| Reach the internet (1.1.1.1, google.com, linkedin.com) | blocked |
| Read your Documents, Gemini login, Claude folder | blocked |
| Write in its own workspace | works |
| Reach other local services (localhost) | **gap**: Windows Firewall does not filter loopback. Fix: a WFP filter (next step) |
| Read a profile folder that grants access to all local users (the Desktop on this laptop had `BUILTIN\Users: Modify`) | **gap** until you click "hide shared folders from the box". That adds a deny entry for the box account only |

## Run

```powershell
cd app
dotnet build MemoryPassport.slnx
.\src\MemoryPassport.App\bin\Debug\net10.0-windows\MemoryPassport.exe
```

Demo folders with working hook configs: `demo/claude-code` (run `claude` there) and `demo/gemini-cli` (needs `npm install -g @google/gemini-cli`).

## 3-minute demo script

1. **home**: Protection ON, 0 ports, your agents with logos.
2. **agents**: `[ connect ]` Claude Code.
3. In a project, ask Claude to read a file. A green ALLOW appears on home and in the status bar.
4. Ask Claude to read `~/.ssh/id_ed25519`. It is a red BLOCK, and Claude itself reports that Passport blocked it.
5. Ask Claude to message a recruiter on LinkedIn. The approval card pops over everything. Press `n`.
6. **permissions**: switch to Strict and show "Send messages" turning to Block.
7. **safe box**: `[ run safety test ]` gives the checklist. Then `[ run in safe box ]` and type `curl.exe https://www.linkedin.com` in the box window: it fails. This is the moment that shows it is not a wrapper.
8. **activity**: `[ verify receipts ]`.

## Limits

- Agents that run as you with hooks: the harness enforces the decision. A malicious program running as you can skip hooks; that is what the Safe box is for.
- Cloud agents (Muse in the cloud, Grok Bot): local enforcement cannot reach them. The control is not giving them your sessions.
- Full research and trade-offs: `docs/research/01-enforcement-research.md`.
