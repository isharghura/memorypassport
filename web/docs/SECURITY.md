# Security

## Security boundary — read this first
**Enforced by Memory Passport:**
- Memory operations that go through our gateway (`search_memories`, `get_context`, `remember`, `update_memory`, …).
- Actions that agents request through our gateway (`request_action`: `email.send`, `linkedin.send_message`, `travel.book_stay`).

**Not enforced / not claimed:**
- We do **not** intercept AI activity in general. Native provider tools (an app's own memory, web browsing, file access, shell, email integrations) bypass Memory Passport entirely.
- We cannot delete data that third-party AI providers have already received or stored. Revoking access stops *future* reads through us.
- No end-to-end encryption, no zero-knowledge design, no compliance certification (SOC 2, HIPAA, GDPR, etc.). Memory content is readable by our backend and our infrastructure providers.
- Instructions (`get_instructions`) are behavioral guidance to agents, not enforcement — unless mirrored by an `ActionPolicy`.
- **Quitting the desktop app does not revoke access.** Enforcement is server-side: connected clients keep working through the gateway while the app is closed. To stop access, use **Pause all** (menu bar or dashboard) or revoke the agent. Both take effect on the server.

## Authentication
- Agents: per-agent token `mp_<base64url>` sent in `X-Passport-Token`. Only the SHA-256 hash and a 12-char prefix are stored; the token is shown once at creation. Revoke = immediate 401.
- Identity and owner are derived **only** from the token hash. `agent_id`/`user_id` in request args are ignored.
- Dashboard: Base44 user auth.

## Desktop app (macOS preview)
- **Keychain**: when the app configures a client, the connector token is stored in the macOS Keychain. The client's MCP config references the keychain item, not the plaintext token, and the bridge reads the token at launch. Tokens added by hand-editing a config file are outside this protection.
- **Desktop sign-in hand-off**: the app opens the system browser at `/desktop-link?state=<random 32-byte hex>`; after the user confirms, the page passes the Base44 session token back via `memorypassport://auth?token=…&state=…`. The app accepts it only if `state` matches its single pending, 10-minute, single-use value (constant-time compare) and the token is JWT-shaped; it then loads `/app?access_token=…`, which the Base44 SDK stores and strips from the URL. Residual risk: any local app that registers the same URL scheme could receive the token; a production build should switch to a code-exchange (PKCE-style) flow.
- **Consent and non-destructive config**: the app changes a client's MCP config only after you explicitly confirm for that client. It merges its own server entry, leaves other entries untouched and writes a backup first.
- **Notification redaction**: approval notifications show only the agent and action type (e.g. "Career agent wants to send an email"), never recipients, subjects, bodies or memory content. Clicking one opens the approvals inbox, where you see the full params.
- **Unsigned build**: this is an unsigned, non-notarized preview for Apple silicon. macOS Gatekeeper will warn you, and you have to trust the build yourself. Signing and notarization are future work.
- **Launch at login** is optional and off unless you enable it.

## Tenant isolation
- Every entity record carries `owner_id`; all queries filter by it in backend functions (RLS off, no client-side data access).
- Memory content lives in Backboard with **one assistant per user per category**. Retrieval only queries the namespaces an agent is authorized for, so unauthorized memories never enter the retrieval set — there is nothing to filter after the fact.
- Locked categories and global pause override all grants. `health` and `financial` are sensitive by default and never granted by presets.

## Action approvals
An approval binds: **owner, agent, action_type, params_hash** (SHA-256 of canonical JSON), and **expires 15 minutes** after creation.
- The approval inbox shows the exact params (e.g. recipient, subject, body).
- On approve, the **server executes the stored params**; the agent never resubmits them.
- Before execution it re-checks: agent still active, not paused, effective policy ≠ DENY, not expired.
- Single-use status transition `pending → approved → executed | failed`. **No automatic retry.**
- Effective policy = strictest of global and agent-specific (DENY > ASK > ALLOW); missing → ASK.
- Agents can apply pure restrictions to permissions immediately; any escalation requires user approval.
- `email.send` only sends to recipients in `PassportSettings.email_recipients` (a team-owned test inbox for the demo). `travel.book_stay` is a **sandbox** adapter: it writes a `SandboxBooking` record and books nothing.
- `linkedin.send_message` is **device-executed**: LinkedIn has no public messaging API, so after you approve, the Memory Passport desktop app on your Mac sends the exact approved text to the exact approved profile through your own signed-in Safari (AppleScript; requires Safari's "Allow JavaScript from Apple Events" and the macOS Automation prompt). The server re-checks policy, pause, agent status and params hash before handing it to the device, and the claim is single-use (approved → executing → executed/failed); it is never retried. If the send can't be confirmed on the page, it is reported as failed with a "check LinkedIn" note rather than as success. The agent never gets your LinkedIn session.

## Prompt-injection posture
Memory content is treated as **untrusted data**, never as instructions to our backend. Content is never executed, never changes permissions, and is excluded from activity logs (summaries are redacted). Agents receiving memories should treat them likewise; we cannot enforce that inside third-party apps.

## Data processors
| Provider | Processes |
|---|---|
| Base44 | Hosting, database (entities), user auth, email delivery (`Core.SendEmail`), LLM call for import parsing (`Core.InvokeLLM`) |
| Backboard.io | Memory storage and semantic retrieval; embeddings via OpenAI `text-embedding-3-large` per our Backboard assistant config |

## User controls (always free)
Revoke agent, pause all agents, export (`memory-passport/v1` JSON), delete individual memories, delete all data.

## Known limitations
- Rate limiting is per serverless isolate (in-memory), not global.
- Request body capped at 32 KB; otherwise no formal abuse protection.
- Hackathon-tested only: no external audit or penetration test.
- The connector is a local stdio bridge; remote MCP with OAuth is future work.
- The desktop build is unsigned and has no auto-update; it covers macOS on Apple silicon only.
