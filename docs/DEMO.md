# Demo script (90–120 s)

**Setup before going on stage:** Memory Passport **desktop app** open (unsigned preview; first launch was approved in Gatekeeper beforehand). Dashboard → Settings → **Load demo data** (`demo.seed`, synthetic). Clients connected via the app's one-click setup: **Client A = Claude Code**, **Client B = Claude Desktop** (or the **Memory Passport test client**, labeled on screen as such). Also a `career`-preset agent with `can_request_actions`. `email_recipients` = team test inbox only. macOS notifications enabled; email inbox open in a browser tab.

| t | Screen | Say / do |
|---|---|---|
| 0:00 | Slide | "Every AI app you use forgets you, or remembers you only inside its own walls. And nobody shows you what each one can see or do. Memory Passport is a personal AI control center that runs on your computer." |
| 0:10 | Desktop app + menu bar | Show the menu bar item: connected apps, pending approvals = 0. "Connected in one click. Tokens live in Keychain." |
| 0:15 | Claude Code | *"Remember: my current project is a multiplayer game about ants, I prefer Godot, budget $200."* → `remember`. |
| 0:27 | Desktop app → Memories | Memory appears with **source app: Claude Code**. |
| 0:33 | Client B, fresh session | *"What am I working on?"* → returns the ant game, Godot, $200. "Different app, same you." |
| 0:45 | Desktop app → Permissions | Turn off **Projects → read** for Client B. |
| 0:51 | Client B, fresh session | Same question → `projects` listed under `denied_categories`; no content. |
| 0:57 | Menu bar → recent activity | Denied event for Client B (redacted). |
| 1:02 | Claude Code | *"Don't let any coding agent read my health category."* → `request_permission_change`, a pure restriction, so it applies immediately. Show it in Permissions. |
| 1:12 | Career agent | *"Draft outreach to a recruiter and send it."* → `request_action email.send` → pending. **Native notification arrives** ("Career agent wants to send an email"; no recipient or body shown). |
| 1:18 | Click notification → Approvals | Inbox shows recipient, subject, body and reason. **Deny.** "Nothing was sent." |
| 1:27 | Career agent | Separate safe request to the **team test inbox** → notification → **Approve** → the server sends the stored params → email arrives. |
| 1:38 | Menu bar | **Pause all agent access** → Client B request now returns 423. "One switch, enforced on the server. Quitting the app wouldn't do this; pausing does." Resume. |
| 1:48 | Slide | "You already pay for AI. Make every AI you pay for work together. Free for 2 apps; Pro $9.99/mo. Revoke, export, delete and pause are always free." |

Honesty line if asked: we control only memory and actions routed through Memory Passport, not the apps' native tools. The macOS build is an unsigned preview.

## Backup plan
- MCP client misbehaves → run the client steps from the **Memory Passport test client** (`client_type: test-client`), stating on screen "test client calling the same gateway."
- Desktop app fails → use the web dashboard in a browser (same Base44 dashboard). Show approvals in the web inbox instead of a notification, and pause from Settings.
- Notification doesn't appear (Focus mode / permissions) → open the approvals inbox from the menu bar's pending count.
- Email slow → show the `executed` approval in Activity, then the inbox later.

## Reset procedure
1. Dashboard → Settings → **Load demo data** (reseeds synthetic memories, agents, policies).
2. Re-enable Projects read for Client B and remove the health restriction.
3. Deny any pending approvals so the inbox and the menu bar count are empty.
4. Confirm global pause is **off** (menu bar shows Active).
5. Restart Client A/B sessions so no context is cached in the chat.
