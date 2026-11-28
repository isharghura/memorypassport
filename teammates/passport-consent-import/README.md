# Memory Passport

**Switch your AI. Keep yourself.**

Memory Passport is one memory vault that you own and that every AI app you use can share, with
permissions you control. It is enforced by the vault, not by the AI. AI apps connect over
[MCP](https://modelcontextprotocol.io). Each app gets its own token and only sees the categories you allow.

It's like 1Password for AI memory, with an OS-style permission system.

## Why someone pays for this

| Who | Pain today | What they get |
|---|---|---|
| People paying for 2+ AI subscriptions (ChatGPT + Claude + Gemini) | Every app has a separate, partial picture of them; switching means re-explaining | One profile every app reads from |
| Developers using Claude Code, Cursor and a chat app together | Project context is re-typed into every tool | Shared `projects/*` memory across tools |
| Privacy-conscious users | No idea what each AI "knows"; can't revoke it | Per-app, per-category grants, an access log, and a kill switch |
| Teams (later) | Context leaves with the person; no control over which model sees client data | Shared project memory and admin policies |

*These are hypotheses for the hackathon. None of them has been validated with customers yet.*

### Pricing
- **Personal: free.** Local vault, up to 3 connected apps, import, inbox, access log, kill switch.
- **Pro: $6/month.** Unlimited apps, end-to-end encrypted sync across devices, and a hosted HTTPS MCP endpoint, so web and mobile AI apps that can't reach `localhost` can connect.
- **Teams: $12/seat/month.** Shared project memory, admin policies (e.g. "no client data to model X"), audit export, and one-click offboarding.

The free tier is the whole local product. You pay for it to follow you everywhere (sync plus a hosted endpoint), which costs us real infrastructure money. *Sync, the hosted endpoint and Teams are roadmap items; they are not built in this repo.*

## What's built (works end to end)

- **MCP server** (stdio and Streamable HTTP) with tools: `recall`, `remember`, `update_memory`, `forget`, `my_access`, `request_access`.
- **Server-side permission enforcement**: per app × category × {read, write, modify, delete}, with optional expiry (time-boxed access). A `*` grant means all categories.
- **Locked memories**: never returned to any app, even one with full access. Agents get "not found", so they can't even probe for them.
- **Inbox (anti-poisoning)**: by default, an app's writes, edits and deletes wait for your approval. A prompt-injected or confused AI can't silently rewrite who you are. Auto-approve is a per-app toggle.
- **Conversational permissions**: an AI that gets denied can call `request_access(category, perms, reason, ttl_hours)`. You approve it in the inbox, and the grant is widened, time-boxed if requested.
- **Access log**: every read (including which memory ids were returned), write and denial, per app.
- **Kill switch**: revoke every grant for every app in one click.
- **Import (cold start)**: paste "everything you remember about me" from your current AI, or upload a ChatGPT or Claude `conversations.json` export. Facts are extracted, categorized, deduped, and sent to the inbox for review.
- **Context card**: a one-paste Markdown summary of chosen categories, for AIs that can't connect over MCP yet.
- **Dashboard**: memories, apps & permission matrix, inbox, access log, import, context card, connect instructions, pricing.
- **Local security**: binds to 127.0.0.1, has a Host-header check (DNS rebinding), requires an owner key for the dashboard API (blocks CSRF from other websites), and stores agent tokens only as SHA-256 hashes.

## Quick start

Requires Node ≥ 23.6 (it uses built-in `node:sqlite` and runs TypeScript directly; there is no build step).

```bash
npm install
npm run demo          # seeds a vault with 6 memories + 2 apps, prints their tokens
npm start             # dashboard at http://localhost:4747
```

### Connect Claude Desktop (stdio)
Create an app in the dashboard (**Apps → Connect app**), tick its permissions, then add this to `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "memory-passport": {
      "command": "node",
      "args": ["/abs/path/to/memorypassport/src/cli.ts", "mcp"],
      "env": { "MP_AGENT_TOKEN": "mp_..." }
    }
  }
}
```

### Connect Claude Code
```bash
claude mcp add memory-passport -e MP_AGENT_TOKEN=mp_... -- node /abs/path/src/cli.ts mcp
# or over HTTP while `npm start` is running:
claude mcp add --transport http memory-passport http://localhost:4747/mcp --header "Authorization: Bearer mp_..."
```

### Other clients
Any MCP client that supports Streamable HTTP can use `http://localhost:4747/mcp` with an
`Authorization: Bearer <token>` header. Hosted chat apps that only accept public HTTPS
connectors need a tunnel (or the Pro hosted endpoint). *Whether a particular hosted app (e.g. ChatGPT)
accepts custom MCP connectors on your plan has not been verified here; check that vendor's current docs.*

## 2-minute demo script
1. `npm run demo && npm start`, then open the dashboard. Show **Memories** (the finance one is locked).
2. Connect Claude Code with the *Claude Desktop* token: "what do you know about me?" Claude calls `recall` and gets everything except the locked memory.
3. Connect a second client with the *ChatGPT* token (work: read, preferences: read+write for 24h). Ask about health. Memory Passport denies it, and the AI calls `request_access`. Approve it in **Inbox**, ask again, and now it works.
4. In the second client, say "remember that I moved to Berlin". The fact shows up in **Inbox**, not in memory, until you approve it.
5. Show the **Access log**, then hit **Revoke all access**.
6. **Import**: paste ChatGPT's answer to "list everything you remember about me". You now have a passport.

## Architecture
```
 AI app ──MCP (stdio | HTTP + bearer token)──▶ mcp.ts ──▶ agentApi.ts ──▶ policy.ts (authorize)
                                                               │
 Dashboard (web/index.html) ──REST + owner key──▶ http.ts ──▶ store.ts (SQLite: memories, agents,
                                                                         grants, pending, audit)
```
- `src/policy.ts`: the single, pure authorization function.
- `src/agentApi.ts`: everything an agent can do. Every call is authorized and audited.
- `src/store.ts`: SQLite persistence (`MP_DB`, default `~/.memory-passport/passport.db`).
- `src/importer.ts`: export parsers, fact extraction, context card.

## Known limitations
- The vault is not encrypted at rest; it relies on OS file permissions. E2E encryption comes with sync.
- `recall` uses keyword matching, not embeddings.
- Import extraction is heuristic (first-person statements). It is deliberately conservative, and everything goes through review.
- Single user, local only.

## Development
```bash
npm run check   # tsc + node --test (policy, importer, MCP end-to-end, HTTP end-to-end)
```
