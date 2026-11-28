# Memory Passport — Shared Contract (single source of truth)

All workstreams build against this file. Change it only via the integration owner.

## Runtime layout

```
base44/                      Base44 project (CLI-managed)
  config.jsonc
  entities/*.jsonc           data model (all RLS false: only backend functions touch data)
  shared/*.ts                shared Deno code (authz engine, memory provider, actions, store)
  functions/agentApi/entry.ts  agent gateway (connector token auth) — HTTP POST
  functions/app/entry.ts       dashboard API (Base44 user auth) — base44.functions.invoke('app', ...)
src/                         React + Vite dashboard + landing (Base44 template)
connector/                   stdio MCP bridge (Node, @modelcontextprotocol/sdk), bundled to connector/dist/memory-passport-mcp.mjs
public/connector/memory-passport-mcp.mjs  copy of the bundle served by the deployed site for one-line install
tests/                       acceptance tests against the deployed backend
```

## Categories

`personal | preferences | projects | work | education | health | financial | custom`
Sensitive by default: `health`, `financial` (never granted by presets).

## Entities (Base44). Every record has `owner_id` (Base44 user id). Built-ins: `id`, `created_date`, `updated_date`.

| Entity | Fields |
|---|---|
| `Memory` | owner_id, category, content, tags[], sensitivity (`normal`/`sensitive`), status (`active`/`archived`), source_app (display name), source_agent_id (null = user), provider (`backboard`/`local`), provider_ref, provider_namespace, shared_agent_ids[] (individual-fact grants) |
| `Namespace` | owner_id, category, provider (`backboard`), provider_namespace (Backboard assistant_id) |
| `Agent` | owner_id, name, client_type (`claude-code`/`claude-desktop`/`codex`/`cursor`/`omp`/`test-client`/`other`), token_hash (sha256 hex), token_prefix (first 12 chars), status (`active`/`revoked`), read_categories[], write_categories[], can_request_actions (bool), last_seen_at, last_tool, verified_at (first authenticated request) |
| `Grant` | owner_id, agent_id, category, access (`read`/`write`), expires_at (ISO), approval_id, status (`active`/`revoked`) |
| `ActionPolicy` | owner_id, agent_id (`"*"` = global), action_type, policy (`ALLOW`/`ASK`/`DENY`) |
| `ApprovalRequest` | owner_id, agent_id, agent_name, kind (`action`/`memory_access`/`permission_change`), action_type, params (object), params_hash, reason (agent-provided), consequences, status (`pending`/`approved`/`denied`/`expired`/`executed`/`failed`/`cancelled`), expires_at, decided_at, decision_mode (`once`/`persistent`), executed_at, result (object), error, idempotency_key |
| `Activity` | owner_id, agent_id, actor (display), type, summary (redacted: never memory content), outcome (`allowed`/`denied`/`pending`/`executed`/`failed`/`info`), details (object, redacted) |
| `Instruction` | owner_id, text, scope (`global`/`coding`/`writing`/`travel`/`career`/`shopping`), active (bool), enforced_by (optional action_type when mirrored by an ActionPolicy) |
| `PassportSettings` | owner_id, global_pause (bool), locked_categories[] (no agent may read/write), email_recipients[] (allowed recipients for email.send), plan (`free`/`pro`), onboarding_step (number), display_name |
| `Task` | owner_id, title, objective, status (`active`/`blocked`/`done`), decisions[], completed_steps[], next_steps[], contributors[] (agent names), memory_refs[], last_agent, handoff_note |
| `UpgradeIntent` | owner_id, email, plan (`pro_monthly`/`pro_yearly`), note |
| `SandboxBooking` | owner_id, listing, check_in, check_out, total_usd, agent_name, approval_id — clearly labeled sandbox effect |

## Agent gateway — `POST https://<app-domain>/functions/agentApi`

Headers: `X-Passport-Token: mp_<base64url>` (never Authorization), `Content-Type: application/json`.
Body: `{ "tool": string, "args": object }` (≤ 32 KB). Identity/user derived ONLY from token hash. Any `agent_id`/`user_id` in args is ignored.
Response: `200 { ok: true, data }` or `{ ok: false, error: { code, message } }` with HTTP 401 (bad/revoked token), 403 (denied), 400 (validation), 423 (global pause), 429 (rate), 500.

| tool | args | data |
|---|---|---|
| `get_my_permissions` | {} | { agent:{name, client_type}, read_categories[], write_categories[], temporary_grants[{category,access,expires_at}], locked_categories[], can_request_actions, action_policies[{action_type, policy, source:'global'/'agent'}], paused } |
| `get_context` | { query? } | { instructions[], memories[], tasks[], shared_facts[], readable_categories[], note } |
| `search_memories` | { query, category?, limit?≤20 } | { memories[{id, category, content, source_app, updated_date, tags}], retrieval:'semantic'/'keyword-fallback', denied_categories[] (names only) } |
| `remember` | { content, category, tags?[], sensitivity? } | { memory } (only after Backboard + entity persistence both succeed) |
| `update_memory` | { memory_id, content } | { memory } (requires write on memory.category) |
| `get_instructions` | { scope? } | { instructions[{text, scope}], note:'behavioral, not enforced' } |
| `get_preferences` | {} | memories in `preferences` (if readable) |
| `list_memory_categories` | {} | { categories[{category, read, write, count? (only if readable)}] } |
| `request_memory_access` | { category, access:'read'/'write', duration_minutes?, reason } | { request_id, status:'pending' } |
| `request_permission_change` | { changes[], reason } | { applied:boolean, request_id?, status } — pure restrictions apply immediately; any escalation → pending approval |
| `request_action` | { action_type, params, reason, idempotency_key? } | { request_id, status, result? } |
| `get_approval_status` | { request_id } | { status, result?, error?, expires_at } (only own agent's requests) |
| `list_actions` | {} | registry [{action_type, description, params schema summary, effective_policy}] |
| `list_tasks` | {} | tasks[] |
| `get_task` | { task_id } | task |
| `update_task` | { task_id?, title?, objective?, status?, decisions?[], completed_steps?[], next_steps?[], handoff_note? } | task (create if no task_id) |

`changes[]` items:
- `{ type:'category_access', target:'self'|'all'|'coding_agents'|<agent name>, category, read?:bool, write?:bool, duration_minutes? }`
- `{ type:'action_policy', target:'global'|'self'|<agent name>, action_type, policy:'ALLOW'|'ASK'|'DENY' }`

Restriction = removes access or makes a policy stricter (DENY > ASK > ALLOW). Anything else is escalation.

## Action registry (`base44/shared/actions.ts`)

| action_type | params | default global policy | adapter |
|---|---|---|---|
| `email.send` | { to, subject, body } | ASK | Base44 `Core.SendEmail`. `to` must be in PassportSettings.email_recipients (team test inbox). Real email. |
| `travel.book_stay` | { listing, check_in, check_out, total_usd } | ASK | **Sandbox**: creates a `SandboxBooking` record. No real booking. |
| `linkedin.send_message` | { recipient_name, profile_url (https://www.linkedin.com/in/<slug>/), message } | ASK | **Device-executed**: after approval the server re-checks and leaves it `approved` (`result.awaiting_device`); the user's desktop app claims it (`local_actions.claim`: approved → executing, single use, same re-checks, 15-min window), sends it through the user's signed-in Safari, and reports `local_actions.complete` (executed/failed). Never retried. |

Effective policy = strictest(global, agent-specific). Missing → ASK. Approval binds: owner, agent, action_type, params_hash (sha256 of canonical JSON), expires_at (15 min). On approval the **server** executes the stored params (agent never resubmits), after re-checking: agent active, not paused, effective policy ≠ DENY, not expired, status transition `pending→approved→executed|failed` single-use. No automatic retry.

## Dashboard API — `base44.functions.invoke('app', { op, args })` → `{ data }` (`{ ok, data }` / `{ ok:false, error }`)

| op | args |
|---|---|
| `bootstrap` | {} → { user, settings, counts:{memories, agents, pending}, agents[], recent_activity[] } (creates settings + default global policies on first call) |
| `memories.list` | { category?, q?, status? } |
| `memories.create` | { content, category, tags?, sensitivity? } |
| `memories.update` | { id, content?, category?, tags?, sensitivity?, status? } |
| `memories.delete` | { id } |
| `memories.search` | { query } (semantic via Backboard) |
| `pulse` | {} → { paused, pending[], revs{Entity: rev} } (cheap live-state poll; pages refetch when a rev changes) |
| `memories.share` | { id, agent_ids[] } |
| `memories.export` | {} → { format:'memory-passport/v1', exported_at, memories[], instructions[] } |
| `import.parse` | { text } → { items[{content, category, sensitivity}] } (Base44 Core.InvokeLLM, heuristic fallback; nothing stored) |
| `import.commit` | { items[] } or { passport: <export json> } |
| `instructions.list/create/update/delete` | { id?, text?, scope?, active? } |
| `agents.list` | {} |
| `agents.create` | { name, client_type, preset:'coding'/'general'/'career'/'readonly' } → { agent, token } (token shown once) |
| `agents.update` | { id, read_categories?, write_categories?, can_request_actions? } |
| `agents.revoke` | { id } |
| `agents.delete` | { id } |
| `grants.list` / `grants.revoke` | { id? } |
| `policies.list` | {} |
| `policies.set` | { agent_id:'*'/<id>, action_type, policy } |
| `approvals.list` | { status? } |
| `approvals.decide` | { id, decision:'approve'/'deny', mode?:'once'/'persistent' } |
| `activity.list` | { limit?, agent_id? } |
| `tasks.list` / `tasks.delete` | { id? } |
| `settings.update` | { global_pause?, locked_categories?, email_recipients?, display_name?, onboarding_step? } |
| `upgrade.intent` | { plan, note? } |
| `account.delete_data` | { confirm:'DELETE' } |
| `demo.seed` | {} (synthetic data) |
| `connector.info` | {} → { gateway_url, connector_url } |
