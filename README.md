# Memory Passport

**Switch your AI. Keep yourself.** — Your memory. Your rules. Any AI.

Memory Passport is a user-owned memory, instruction, permission and action-approval layer shared across AI apps.
Compatible AI apps (Claude Code, Claude Desktop, Cursor, Codex, Oh My Pi — anything that speaks MCP over stdio)
connect through one connector with a per-app, revocable credential. They can read the context you authorized,
save durable memories, hand off tasks, ask for more access, and request consequential actions that you approve
in one inbox.

- Live app: https://memory-passport-f1fb5efc.base44.app
- **Desktop app (primary experience, macOS Apple silicon, unsigned preview)**: https://memory-passport-f1fb5efc.base44.app/downloads/MemoryPassport-macos-arm64.dmg
  — menu bar status and pending count, background operation, native approval notifications, pause/resume all
  agent access, one-click connection of installed AI apps (token in macOS Keychain), browser hand-off sign-in.
  Install: drag to /Applications, then `xattr -dr com.apple.quarantine "/Applications/Memory Passport.app"` (not
  notarized). Source and build steps: `desktop/README.md`.
- Built on **Base44** (auth, entities, Deno backend functions, hosting, secrets, email + LLM integrations) and
  **Backboard.io** (persistent semantic memory — one Backboard namespace per user per category, so memory an app
  isn't authorized to read never enters retrieval).

## Repository

| Path | What |
|---|---|
| `base44/entities/` | Data model (all client access disabled via RLS; only backend functions touch data) |
| `base44/shared/` | Authorization engine, Backboard memory provider, action registry, crypto, activity log |
| `base44/functions/agentApi` | Agent gateway (`POST /functions/agentApi`, header `X-Passport-Token`) |
| `base44/functions/app` | Dashboard API for the signed-in user |
| `src/` | React dashboard + public landing page |
| `connector/` | stdio MCP bridge + labeled test client (see `connector/README.md`) |
| `public/connector/memory-passport-mcp.mjs` | Bundled bridge served by the site for one-line install |
| `tests/acceptance.mjs` | Acceptance tests against the deployed backend |
| `docs/` | Contract, architecture, security boundary, business model, demo script, submission, roadmap |
| `desktop/` | Tauri 2 macOS app (menu bar, notifications, one-click client setup, device-executed actions) |
| `teammates/ashwin/` | Merged from branch `ashwin`: Electron + Hono gateway "security layer" for Email/Files/Calendar/Notes (Windows build workflow: `.github/workflows/windows-build.yml`) |
| `teammates/luis/` | Merged from branch `luis_branch`: native Windows (.NET/WPF) agent gatekeeper with fail-closed Claude Code hook and Safe box sandbox scripts |
| `teammates/passport-consent-import/` | Merged from branch `feat/passport-consent-import`: Node/TypeScript permissioned MCP memory vault with consent-based importer and tests |

Each `teammates/*` directory is a self-contained project with its own `package.json`/README and full git history
(merged with `--allow-unrelated-histories` into a subdirectory so builds don't collide). Run its commands from inside
that directory.

## Quick start (user)

1. Open the live app → **Get your Memory Passport** → sign in.
2. Onboarding: paste a summary your current AI wrote about you (prompt provided), review, import.
3. **Connected Apps → Connect an app**: pick the client, copy the token (shown once) and the setup commands.
4. Start a new session in that app; **Test connection** turns green when the first authenticated request arrives.

Claude Code example:

```bash
mkdir -p ~/.memory-passport && curl -fsSL https://memory-passport-f1fb5efc.base44.app/connector/memory-passport-mcp.mjs -o ~/.memory-passport/memory-passport-mcp.mjs
claude mcp add memory-passport --scope user \
  -e MEMORY_PASSPORT_TOKEN=mp_... \
  -e MEMORY_PASSPORT_URL=https://memory-passport-f1fb5efc.base44.app \
  -- node ~/.memory-passport/memory-passport-mcp.mjs
```

Other clients: `connector/README.md`.

## Development

```bash
npm install
cp .env.example .env              # fill BACKBOARD_API_KEY
npx base44 login
npx base44 secrets set --env-file .env
npx base44 entities push
npx base44 functions deploy
npx base44 build && npx base44 site deploy -y
(cd connector && bun install && bun run build)   # rebuilds public/connector bundle
cat tests/acceptance.mjs | npx base44 exec        # needs Deno; runs as the logged-in user
```

## Docs

- `docs/CONTRACT.md` — API + data model
- `docs/ARCHITECTURE.md` — system design
- `docs/SECURITY.md` — what is and is not enforced
- `docs/BUSINESS.md` — customers, pricing, unit economics
- `docs/DEMO.md` — 2-minute demo script + reset
- `docs/SUBMISSION.md` — hackathon submission + judge Q&A
- `BUILD_STATUS.md` — status, test results, known limitations
