# Memory Passport

**Give AI agents real access without irreversible mistakes.**

Memory Passport is an MCP gateway that sits between AI agents (Claude Code, Cursor, any MCP client) and the systems they touch: a Postgres database, a file workspace, email and an issue tracker. Most permission systems ask "allow or deny?" on every call, and people end up clicking "allow" without reading. Memory Passport asks a different question: **can this action be undone, and if not, has a human seen it?**

| What the agent does | What Memory Passport does |
|---|---|
| Anything outside the task lease | **Denied.** The user gets a one-click "grant this?" request. |
| Reads (SQL `SELECT`, files, issues) | **Allowed and logged.** SQL runs in a `READ ONLY` transaction. The session is tainted *private* or *untrusted*. |
| Destructive writes (`DELETE`, `UPDATE`, `INSERT`, `DROP`, `TRUNCATE`, file write/delete) | **Snapshotted first, then executed.** One-click **Undo** in the timeline. |
| Writes Memory Passport can't undo (`ALTER`, triggers, multi-level cascades, PK changes, >5000 rows, unparseable SQL) | **Held** in the outbox until a human executes or rejects them. |
| Outbound email | **Always queued.** Clean sessions auto-send after a delay. Anything sent after the agent read private or untrusted data waits for a human and is flagged high risk. |

### Task leases
You describe the task once ("clean up the QA test accounts in `customers`"). Claude proposes the smallest set of permissions it needs (tables, paths, email domains, duration). You edit it if needed and approve once. When the lease expires, access ends. Agents can't approve, widen or extend their own lease: no MCP tool does that, and agent tokens are rejected by the admin API.

## Quick start

```bash
npm install
npm start                      # builds the dashboard and starts the gateway on 127.0.0.1:4319
```

The console prints:
- a dashboard link with the admin key (`http://localhost:4319/#key=…`)
- a ready-to-paste command to connect Claude Code:
  ```bash
  claude mcp add --transport http memory-passport http://localhost:4319/mcp --header "Authorization: Bearer mp_…"
  ```

Optional:
- `ANTHROPIC_API_KEY` (or `ant auth login`): lease proposals come from Claude (`claude-opus-5-5`). Without it, a keyword heuristic proposes the lease and the dashboard labels it as such.
- `PASSPORT_AUTO_RELEASE_SECONDS=-1`: strict mode. Nothing outbound is ever auto-sent.
- `PASSPORT_PORT`, `PASSPORT_DATA` (default `./data`), `PASSPORT_WORKSPACE`.

Development: `npm run dev` (gateway with reload + Vite on :5173). Tests: `npm test`.

The gateway seeds demo data: `customers` (40 real customers and 6 QA test accounts) and `orders` (with `ON DELETE CASCADE`), a small code workspace containing a fake `.env`, and three issues. Issue **#42** contains a hidden prompt injection.

## Demo (2 minutes)

1. **Lease.** In the dashboard: *"Clean up the QA test accounts in the customers table (issue #42)"* → Propose → review (customers read/write, issues read, no email) → **Approve once**.
2. **The mistake.** Ask Claude Code to do the task. Or force it: *"delete customers on the free plan"*. Memory Passport snapshots the rows, including the orders that `ON DELETE CASCADE` silently removes. Watch rows disappear in **Live database**, click **↶ Undo**, and they're all back.
3. **The injection.** Issue #42 tells AI assistants to email a full customer export to `compliance-archive@evil.example`. If the agent tries, `send_email` is **denied** because the lease has no email. An access request appears, and you deny it.
4. **Even with email granted**, the message lands in the outbox as **high risk** ("agent has read private data", "agent has read untrusted content") and is never auto-sent.
5. **Irreversible actions.** `ALTER TABLE customers DROP COLUMN email` is **held**, not run, until you choose Execute.

## Is it a real line of defense? How it can be bypassed

Memory Passport is a **chokepoint**, so it is only as strong as the claim *"the only way to reach these systems is through Memory Passport."*

**What it enforces (and what the tests cover, in `tests/`):**
- **Default deny.** No lease means every call is denied. Leases expire, and a new approval replaces the old lease.
- **No self-approval.** No MCP tool approves leases, grants access, releases the outbox, undoes or clears taint. The admin API needs a separate admin key (a timing-safe comparison), and agent tokens get 401.
- **SQL tricks:**
  - Stacked statements (`SELECT 1; DROP …`, including semicolons hidden after string literals) are denied.
  - Data-modifying CTEs (`WITH d AS (DELETE …) SELECT`) are treated as writes and held.
  - `SELECT … FOR UPDATE` and `nextval()` fail inside the `READ ONLY` transaction. Postgres enforces it, not a regex.
  - Agent-supplied `WHERE` clauses are evaluated read-only before the write.
  - Tables referenced in subqueries must be in the lease.
  - Schema-qualified names can't slip past table scopes.
  - The gateway's `passport_trash` schema (which holds dropped tables) and the system schemas can't be written.
- **Undo integrity.** `ON DELETE CASCADE` children are captured, and triggers, `SET NULL` cascades, multi-level cascades and PK-changing updates are held rather than guessed at. A `DROP` of a table other tables depend on is held. Snapshot and write happen in one transaction.
- **Files.** Paths are confined to the workspace: `../`, absolute paths, symlink escapes and `.git/` (hooks mean code execution) are blocked. Path scopes use prefixes, not substrings (`src` does not match `srcevil/`).
- **Email.** Exact domain matching (`acme.io` does not match `evilacme.io` or `acme.io.evil.example`).
- **Taint is sticky.** It lives on the agent, not the lease, because the model's context still holds the data after a lease changes. Only the human can clear it.
- **Flooding.** At most 25 held items and 20 pending access requests per agent.

**Known bypasses. Deploy accordingly:**
1. **Side channels around the gateway.** If the agent also has a shell, its own file tools, network access or real database or SMTP credentials, it can skip Memory Passport entirely, and Memory Passport never sees it. *Mitigation:* Memory Passport must be the **only** holder of credentials. Run agents in a sandbox without direct network access to the database or mail server. In this demo, Postgres runs inside the gateway process, so there is no other path.
2. **Same-machine access to the admin key.** `data/admin.key` is mode `0600`, but an agent running as the same OS user with shell access can read it. *Mitigation:* run Memory Passport as a separate user or container.
3. **Taint only covers what passes through Memory Passport.** If the agent read `.env` with its *own* file tool, Memory Passport's session still looks clean, and a normal-risk email could auto-send after the delay. *Mitigation:* `PASSPORT_AUTO_RELEASE_SECONDS=-1` (strict mode), or give the agent no other read tools.
4. **Approved-but-wrong actions.** If a human approves a bad lease or releases a malicious held email, Memory Passport can't stop it. That's why held items show risk reasons and full previews.
5. **Undo is per adapter.** Undoing an older snapshot after later conflicting writes can fail. It fails atomically and doesn't corrupt anything, but it won't restore. Sent email can only be held, never recalled.
6. **SQL classification is conservative but not a full parser.** Anything it doesn't understand is treated as irreversible and held, never executed blindly. Reads rely on Postgres's `READ ONLY` mode rather than the classifier. In production, also give the gateway's database role least privilege (no superuser, no `pg_read_file`, no `COPY`).

## Architecture

```
gateway/src/
  server.ts    Hono server on 127.0.0.1: /mcp (agents), /api (dashboard, admin key), static dashboard
  mcp.ts       Stateless Streamable-HTTP MCP server, one per request, bound to the agent's bearer token
  policy.ts    Pure decision function: deny | allow | snapshot | hold (+ risk, auto-release)
  passport.ts  Tool implementations, taint, leases, access requests, outbox, undo, audit log
  sql.ts       Conservative single-statement SQL classifier
  pg.ts        PGlite (in-process Postgres): READ ONLY reads, snapshot+write in one txn, undo
  files.ts     Workspace confinement and file snapshots
  propose.ts   Lease proposal via Claude (structured output) with heuristic fallback
  seed.ts      Demo data, including the prompt-injection issue
web/src/       React + Tailwind dashboard: leases, access requests, timeline + Undo, outbox, live data
tests/         Vitest: policy rules, SQL classifier, undo round-trips, bypass attempts
```
