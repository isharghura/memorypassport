# Memory Passport MCP connector

A small local **stdio MCP bridge**. Your AI app launches it; it forwards Memory Passport tool calls to your
Memory Passport gateway (`POST <APP_URL>/functions/agentApi`) using the per-app connection token you created in the
dashboard. It only works in MCP-capable apps that you configure to use it — it does not see or intercept anything
else your AI apps do.

- Requires Node.js 18+. Single file, no dependencies.
- Env: `MEMORY_PASSPORT_TOKEN` (required, one token per app — revoke it any time in the dashboard) and
  `MEMORY_PASSPORT_URL` (your app URL, e.g. `https://your-app.base44.app`).
- macOS alternative to a plaintext token: `MEMORY_PASSPORT_TOKEN_KEYCHAIN=<account>` reads the token from the login
  Keychain (`security find-generic-password -s memory-passport -a <account> -w`). The Memory Passport desktop app
  stores tokens this way and writes configs that use it. `MEMORY_PASSPORT_TOKEN` wins if both are set.
- The token is never logged; logs go to stderr only.

## 1. Download

```bash
mkdir -p ~/.memory-passport && curl -fsSL <APP_URL>/connector/memory-passport-mcp.mjs -o ~/.memory-passport/memory-passport-mcp.mjs
```

Below, replace `mp_...` with the token shown once when you connected the app, and `https://your-app.base44.app` with
your Memory Passport URL. Some apps don't expand `~` in JSON/TOML — use the absolute path (e.g.
`/Users/you/.memory-passport/memory-passport-mcp.mjs`).

## 2. Configure your AI app

### Claude Code

```bash
claude mcp add memory-passport --scope user \
  -e MEMORY_PASSPORT_TOKEN=mp_... \
  -e MEMORY_PASSPORT_URL=https://your-app.base44.app \
  -- node ~/.memory-passport/memory-passport-mcp.mjs
```

Put the server name before `-e` (the `-e` flag takes multiple values). Check with `claude mcp list`.

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or
`%APPDATA%\Claude\claude_desktop_config.json` (Windows), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "memory-passport": {
      "command": "node",
      "args": ["/Users/you/.memory-passport/memory-passport-mcp.mjs"],
      "env": {
        "MEMORY_PASSPORT_TOKEN": "mp_...",
        "MEMORY_PASSPORT_URL": "https://your-app.base44.app"
      }
    }
  }
}
```

### Cursor

`~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "memory-passport": {
      "command": "node",
      "args": ["/Users/you/.memory-passport/memory-passport-mcp.mjs"],
      "env": {
        "MEMORY_PASSPORT_TOKEN": "mp_...",
        "MEMORY_PASSPORT_URL": "https://your-app.base44.app"
      }
    }
  }
}
```

### Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.memory-passport]
command = "node"
args = ["/Users/you/.memory-passport/memory-passport-mcp.mjs"]
env = { MEMORY_PASSPORT_TOKEN = "mp_...", MEMORY_PASSPORT_URL = "https://your-app.base44.app" }
```

Or: `codex mcp add memory-passport --env MEMORY_PASSPORT_TOKEN=mp_... --env MEMORY_PASSPORT_URL=https://your-app.base44.app -- node /Users/you/.memory-passport/memory-passport-mcp.mjs`

### Oh My Pi (omp)

`~/.omp/agent/mcp.json` (user) or `.omp/mcp.json` (project):

```json
{
  "mcpServers": {
    "memory-passport": {
      "type": "stdio",
      "command": "node",
      "args": ["/Users/you/.memory-passport/memory-passport-mcp.mjs"],
      "env": {
        "MEMORY_PASSPORT_TOKEN": "mp_...",
        "MEMORY_PASSPORT_URL": "https://your-app.base44.app"
      }
    }
  }
}
```

omp also imports servers already configured for Claude Code, Codex and Cursor. Use a separate token per app so you
can see and revoke each one independently.

## 3. Recommended instructions (CLAUDE.md / AGENTS.md)

The connector already sends these as MCP server instructions; adding them to your project instructions makes the
behavior more reliable:

```markdown
## Memory Passport
- At the start of each task, call `get_context` (memory-passport MCP) and follow the returned instructions.
- Before asking me to repeat preferences or project details, call `search_memories`.
- Use `remember` only for durable facts, preferences and project decisions I'd want any AI to know. Never store
  secrets or whole conversations. Pick the most specific category.
- If access is denied, tell me; you may call `request_memory_access`. Never work around a denial.
- For consequential actions (email, bookings), prepare the content and call `request_action`; if pending, tell me
  to approve it in the dashboard and check `get_approval_status`.
- If I ask to change what an AI may do, use `request_permission_change`.
- For multi-step work, keep the shared task updated with `update_task` so another AI can continue.
```

## Tools

`get_context`, `search_memories`, `remember`, `update_memory`, `get_instructions`, `get_preferences`,
`list_memory_categories`, `get_my_permissions`, `request_memory_access`, `request_permission_change`,
`request_action`, `get_approval_status`, `list_actions`, `list_tasks`, `get_task`, `update_task`.

Denials, a revoked token, or a global pause come back as tool errors (`isError`) with the reason, so the AI can tell
you what happened.

## Test client (development only)

`dist/test-client.mjs` is a **test client for development and demos, not a commercial AI app**. It spawns the bridge
with its own token and identifies itself as `memory-passport-test-client`:

```bash
export MP_TEST_TOKEN=mp_... MEMORY_PASSPORT_URL=https://your-app.base44.app
node dist/test-client.mjs list
node dist/test-client.mjs get_context '{"query":"planning a trip"}'
node dist/test-client.mjs remember '{"content":"Prefers aisle seats","category":"preferences"}'
```

## Build

```bash
cd connector && bun install && bun run build
```

Produces `dist/memory-passport-mcp.mjs` and `dist/test-client.mjs`, and copies the bridge to
`../public/connector/memory-passport-mcp.mjs` for the one-line install.
