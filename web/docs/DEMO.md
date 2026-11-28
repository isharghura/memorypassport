# Demo script (90–120 s)

Every step below was exercised on the live backend with real clients (Claude Code 2.1 and Oh My Pi via the stdio connector). Nothing is scripted or mocked.

**Before going on stage**
- Memory Passport **desktop app** running (unsigned preview; Gatekeeper approved once), signed in as the demo account. Notifications allowed.
- Demo data loaded: Overview → *Get started* (Onboarding) → **Load demo data** (synthetic persona "Alex Rivera").
- Exactly two connections (free plan): **Claude Code** (preset *Coding*) and **Oh My Pi** (preset *General*, **Actions** enabled in Permissions). Connect both from the desktop app → Connected Apps → *Detected on this Mac* → **Connect automatically** (token goes to Keychain).
- Add the Memory Passport instructions snippet from `connector/README.md` to `~/.claude/CLAUDE.md` so Claude Code uses `remember` instead of its local memory.
- Settings → Email recipients = the team test inbox only. Inbox open in a browser tab.

| t | Screen | Say / do |
|---|---|---|
| 0:00 | Slide / voice | "Imagine spending a year teaching ChatGPT everything about yourself. Tomorrow a better AI ships, you switch, and it knows nothing about you. And every agent has its own rules about what it may do for you. Why should your relationship with AI belong to the model vendor?" |
| 0:12 | Menu bar | Click the Memory Passport menu bar icon: Active, 2 apps connected, 0 pending. "Memory Passport lives on your Mac, independent of whichever AI you use." |
| 0:18 | Claude Code | Ask a judge for a fact, or: *"Remember that my current project is a multiplayer game about ants, I prefer Godot and my budget is $200."* → Claude Code calls `remember` (3 memories). |
| 0:30 | Desktop app → Memory | New memories appear with source **Claude Code**, stored in Backboard. |
| 0:36 | Oh My Pi, fresh session | *"Using my Memory Passport, what engine should I use for my current project and what's my budget?"* → Godot, $200, "saved by Claude Code". "Different provider, same me." |
| 0:50 | Desktop app → Permissions | Click Oh My Pi × **Projects** until it shows **—**. "Enforced on our server, on the next request." |
| 0:55 | Oh My Pi, fresh session | *"What's the budget for my current project?"* → it reports it can't read Projects. |
| 1:03 | Claude Code | *"Never let any of my AIs book accommodation."* → `request_permission_change` (a restriction, so it applies immediately) → Permissions shows **Book accommodation: Deny** globally. "Agents can tighten rules; only I can loosen them." |
| 1:12 | Voice | "Memory is only half the problem. What happens when an AI wants to act for you?" |
| 1:15 | Oh My Pi | *"Draft a short outreach email to the recruiter at <team inbox> about game developer roles and send it through Memory Passport."* → `request_action email.send` → **pending**. Native notification: "Oh My Pi wants to send an email" (no recipient or body in the notification). |
| 1:25 | Click notification → Approvals | Inbox shows To / Subject / Body, the agent's reason marked *unverified*, and the consequence. **Deny** → "Nothing was sent." |
| 1:33 | Oh My Pi | Same request again → **Approve once** → server sends the exact stored email → it arrives in the inbox. "The agent prepares the work. I decide whether it has the authority." |
| 1:45 | Menu bar | **Pause all agent access** → any Oh My Pi request now fails with "paused". Resume. "Quitting the app doesn't revoke anything; Pause does, on the server." |
| 1:52 | Close | "Our first customers already pay for several AI subscriptions. Memory Passport starts free; Passport Pro is proposed at $9.99 a month. We don't want to build another assistant. We want every assistant to feel like yours. **Switch your AI. Keep yourself.**" |

Honesty lines if asked: we enforce only memory and actions routed through Memory Passport, not the apps' native tools or what a provider already cached. The macOS build is an unsigned preview. The booking action is a sandbox.

## Backup plan
- A client misbehaves → use the **Memory Passport test client** (`connector/dist/test-client.mjs`, labeled as a test client) against the same gateway:
  `MP_TEST_TOKEN=mp_... MEMORY_PASSPORT_URL=https://memory-passport-f1fb5efc.base44.app node connector/dist/test-client.mjs search_memories '{"query":"ant game budget"}'`
- Desktop app fails → same dashboard in a browser at https://memory-passport-f1fb5efc.base44.app/app (approvals arrive within ~5 s).
- Notification missing (Focus mode) → open Approvals from the menu bar's pending item.
- Email slow → show the `executed` record in Approvals → History and Activity.
- "Too many requests" banner (Base44 read rate limit) → wait ~10 s; the app retries reads automatically.

## Reset procedure
1. Approvals: deny anything pending (menu bar shows 0 pending).
2. Permissions: give Oh My Pi Projects read again; set *Book accommodation* back to **Ask** globally.
3. Memory: delete the ant-game memories (to re-run the "remember" step live).
4. Confirm pause is **off** (menu bar shows Active).
5. Start fresh Claude Code / Oh My Pi sessions.
