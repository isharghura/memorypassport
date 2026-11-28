# BUILD_STATUS

Branch `ishar` · Live web app: https://memory-passport-f1fb5efc.base44.app · Desktop: `desktop/` (Tauri 2, macOS Apple silicon, unsigned preview)

## Demo readiness

| Flow | Status |
|---|---|
| Claude Code stores a memory → Oh My Pi (fresh session, different provider) retrieves it | ✅ verified with the real CLIs through configs written by the desktop app's one-click setup (token read from Keychain) |
| Write to a category the app may not write → refused, model tells the user | ✅ Claude Code's "learning Rust" (Education) was refused and it offered `request_memory_access` |
| Revoke a category for one app → next request can't see it | ✅ verified with Oh My Pi (Projects removed → it reported it can't read Projects) |
| Real client requests `email.send` → pending in inbox → deny → nothing sent | ✅ verified (Oh My Pi drafted recruiter email; denied; activity logged) |
| Approve → real email delivered to allow-listed team inbox | ✅ acceptance test #23/24 (Base44 Core.SendEmail) |
| Conversational restriction ("never book accommodation") applies immediately; loosening becomes an approval | ✅ verified via gateway (`applied` vs `pending`) |
| New approval appears in dashboard without reload | ✅ ~5.7 s (one `pulse` poll every 5 s) |
| Desktop: launch, dashboard, menu bar with pending count, browser hand-off sign-in | ✅ verified on this Mac (user signed in via "Sign in with your browser") |
| Desktop: native notification → click opens Approvals on the request | ✅ verified by the user |
| Desktop: menu bar Pause → agents get HTTP 423; Resume → 200 | ✅ verified |
| Desktop: one-click Connect for Claude Code and Oh My Pi | ✅ verified (`claude mcp get` shows keychain reference, no plaintext token; omp `mcp.json` entry) |

## Completed
- **Base44**: app `6b0a1baa99bc8d0df1fb5efc`; 12 entities (RLS: no client writes; reads limited to own `owner_id`; `token_hash` hidden); functions `agentApi` (agent gateway) and `app` (dashboard API); secret `BACKBOARD_API_KEY`; Core.SendEmail for the email action; Core.InvokeLLM for import parsing; hosting.
- **Backboard**: one assistant per (user, category) = hard namespace isolation; add/search/update/delete used directly; Backboard auto-memory/threads not used (would bypass permissions). Keyword fallback if Backboard errors (reported as `retrieval: keyword-fallback`).
- **Authorization**: tokens `mp_` + 32 random bytes, stored as SHA-256; identity/owner derived only from token; per-agent read/write categories; locked categories; temporary grants; global pause (423); action policies ALLOW/ASK/DENY with strictest-wins; agent can only restrict itself, escalations become approvals; approvals bound to owner/agent/action/params hash, 15-min expiry, single-use conditional claim, server executes stored params, re-check before execution, no auto-retry; idempotency on duplicate submissions; free-plan limits (2 apps / 250 memories) server-side.
- **MCP connector** (`connector/`): 16 tools, official SDK, single-file bundle served at `/connector/memory-passport-mcp.mjs`; token via env or macOS Keychain (`MEMORY_PASSPORT_TOKEN_KEYCHAIN`); labeled test client.
- **Dashboard** (`src/`): landing, login, onboarding/import (LLM parse → review → commit, JSON import, demo data), Memory, Instructions, Connected Apps (setup snippets + real connection test), Permissions matrix + action policies, Approvals inbox, Activity, Tasks, Settings (export, delete all, recipients allow-list, upgrade-intent reservation, launch at login on desktop).
- **Desktop** (`desktop/`): Tauri 2 shell loading the dashboard; menu bar (status, pending count, apps, recent activity, open, pause/resume, settings, quit); close-to-hide; native notifications (no action details); detect installed clients (Claude Code, Claude Desktop, Cursor, Codex, Oh My Pi) and one-click configure with consent, non-destructive merge + backup, token in Keychain; launch at login (opt-in). `.app` 7.3 MB, `.dmg` 2.9 MB at `/downloads/MemoryPassport-macos-arm64.dmg`.
- **Billing**: Pro upgrade = early-access reservation (`UpgradeIntent`), no payment taken (Stripe not connected — needs a human to connect a Stripe account in Base44).

## Test results (actually executed)
- `cat tests/acceptance.mjs | npx base44 exec` → **27/27 passed** (latest run after final backend deploy). Covers acceptance items 1, 3–17, 19–28 plus plan limit, email allow-list, no-token rejection.
- Real MCP clients: Claude Code 2.1.332 (`--mcp-config`) stored 3 memories; Oh My Pi retrieved them in a new session and cited Claude Code as the source; after removing Projects read it could no longer see them; Oh My Pi's `email.send` request appeared pending and was denied.
- Desktop: `cargo test` 15/15 (config merge preserves unrelated servers/settings, backups, TOML byte-for-byte restore; deep-link state/token validation); Keychain round trip; end-to-end configure in a fake HOME; deep link with wrong state ignored; launched `.app` from /Applications, signed in via browser hand-off, notification + click-through, tray pause/resume confirmed against the gateway (423/200).
- UI: all /app pages rendered against live data; approve/deny via UI; upgrade reservation submitted.

## Not tested / limitations
- #2 account creation via email sign-up and #12 true cross-user isolation with a second real account were not run (isolation is enforced by `owner_id` scoping on every query + per-user Backboard namespaces; only foreign/unknown-id access was tested).
- #18 temporary-grant expiry by waiting was not run (grant revoke was).
- Base44 entity read rate limit (~70 list calls/min per user; service-role calls share one app-wide allowance) is the main scaling risk. Mitigated with per-isolate caches validated by revision counters, a single 5 s `pulse` poll, and retries for read ops. Heavy page reloading can still briefly show "Too many requests".
- Shared tasks are visible to every active connection regardless of memory categories.
- Rate limiting of agents is per function isolate (60/min/agent), not global.
- Email action only sends to allow-listed addresses that are registered users of the Base44 app.
- `travel.book_stay` is a sandbox adapter (writes a `SandboxBooking`; no real booking).
- Only stdio MCP; ChatGPT/Claude.ai/Gemini web apps are not supported (need remote MCP + OAuth).
- Desktop build is ad-hoc signed only, not notarized; Apple silicon only; Windows untested.
- Memory Passport only controls its own memory operations and mediated actions; it cannot block providers' native tools or delete data other providers already received.
