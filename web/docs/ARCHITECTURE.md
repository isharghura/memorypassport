# Architecture

Memory Passport is **a personal AI control center that runs on your computer**. It is a user-controlled memory, instruction, permission and action-approval layer that local AI apps reach through one gateway. Interface details live in [CONTRACT.md](CONTRACT.md).

```mermaid
flowchart LR
  subgraph Mac["User's Mac"]
    subgraph Clients["AI apps"]
      CC[Claude Code]
      CD[Claude Desktop]
      CX[Codex]
      CU[Cursor]
      OMP[Oh My Pi]
      TC[Memory Passport test client]
    end
    BR["Connector: stdio MCP bridge<br/>memory-passport-mcp.mjs"]
    KC[("macOS Keychain<br/>connector tokens")]
    subgraph DA["Desktop app (Tauri 2)"]
      WIN["Window: Base44 dashboard"]
      MB["Menu bar: status · pending approvals<br/>connected apps · activity · pause/resume"]
      NOTIF["Native notifications<br/>(redacted)"]
      CFG["One-click MCP config<br/>consent · merge · backup"]
    end
    CFG -->|writes entry referencing keychain item| Clients
    CFG -->|stores token| KC
    BR -->|reads token| KC
  end
  CC & CD & CX & CU & OMP -->|stdio MCP| BR
  BR -->|"HTTPS POST {tool,args}<br/>X-Passport-Token"| GW
  TC -->|HTTPS| GW

  subgraph Base44
    GW["agentApi function<br/>token → sha256 → Agent"]
    AZ["Authz engine<br/>pause · locked categories · read/write grants<br/>action policies (strictest wins)"]
    APP["app function<br/>(Base44 user auth)"]
    ENT[("Entities<br/>Memory · Namespace · Agent · Grant<br/>ActionPolicy · ApprovalRequest · Activity<br/>Instruction · PassportSettings · Task<br/>UpgradeIntent · SandboxBooking")]
    ACT["Action adapters<br/>email.send → Core.SendEmail (allow-listed inbox)<br/>travel.book_stay → SandboxBooking (SANDBOX)"]
    WEB["Web app: marketing · pricing · account<br/>downloads · remote dashboard"]
  end

  GW --> AZ
  AZ -->|authorized categories only| BB
  AZ -->|"ALLOW → execute / ASK → ApprovalRequest"| ACT
  AZ --> ENT
  WIN & MB & WEB -->|"functions.invoke('app', {op,args})"| APP
  APP --> ENT
  APP -->|approve → re-check → execute stored params| ACT
  APP --> BB
  APP -.->|pending approvals| NOTIF

  subgraph BB["Backboard.io"]
    NS1["assistant: user A / projects"]
    NS2["assistant: user A / preferences"]
    NS3["assistant: user A / health …"]
  end
```

## Desktop app (`desktop/`, macOS preview)
- **Tauri 2**, unsigned preview build for Apple silicon. The window loads the same Base44 dashboard as the web app, so there is no second UI codebase.
- **Menu bar item**: status, pending approvals count, connected apps, recent activity, open dashboard, **pause/resume all agent access** (`settings.update { global_pause }`), settings, quit.
- **Background**: closing the window keeps the app running in the menu bar. Optional launch at login.
- **Native approval notifications**: show agent and action type only, never params. Clicking one reopens the app on the approvals inbox.
- **One-click client setup**: detects Claude Code, Claude Desktop, Cursor, Codex and Oh My Pi. After explicit per-client consent it creates an agent (`agents.create`) and stores the token in the macOS Keychain. It then merges a Memory Passport MCP server entry into the client config without removing other entries, after writing a backup. The config references the keychain item, not the plaintext token.
- **Browser hand-off sign-in**: "Sign in with your browser" opens `/desktop-link?state=…` in the default browser (where Google sign-in and passkeys work), which returns the session via the `memorypassport://auth` deep link; the app validates the one-time `state` before loading the dashboard.
- **Live state**: the dashboard polls one cheap `pulse` op every 5 s (pause flag, pending approvals, per-entity revision counters); pages refetch only when a revision changes. The same loop updates the menu bar and raises notifications for new approvals, so it keeps running while the window is hidden.
- **Quitting ≠ revoking**: the app is a control surface. Enforcement lives in the server, so clients keep their current permissions while the app is closed. Pause and revoke act server-side.
- **Web app** remains for marketing, pricing, account, downloads and remote dashboard access.

## Request path (agent)
1. AI app calls an MCP tool; the local bridge forwards `{tool,args}` with the agent's `X-Passport-Token` (read from Keychain when configured by the desktop app).
2. `agentApi` hashes the token and loads the `Agent` → owner. Any `agent_id`/`user_id` in args is ignored.
3. The authz engine checks global pause, locked categories, the agent's read/write categories and temporary `Grant`s, and the effective action policy.
4. Memory ops query only the Backboard namespaces (one assistant per user+category) the agent may read. Denied categories come back as names only.
5. Actions: `ALLOW` executes, `ASK` creates an `ApprovalRequest` (surfaced as a desktop notification), `DENY` refuses. Every decision writes a redacted `Activity` event.

## Request path (user)
Desktop window, menu bar, or web dashboard → `app` function (Base44 auth) for memories, import/export, agents/tokens, permissions, policies, approvals, activity, tasks, settings, upgrade intent, demo seed, and data deletion.

## Storage
- **Base44 entities**: source of truth for metadata, permissions, approvals, activity. Every record is scoped by `owner_id`; RLS is off and only backend functions read or write.
- **Backboard**: memory content + semantic retrieval. A memory is reported as stored only after both Backboard and the entity write succeed. If semantic search fails, retrieval falls back to keyword search (`retrieval: 'keyword-fallback'`).
- **Local Mac**: connector tokens (Keychain), client MCP config entries and their backups. No memory content is cached locally by design.
