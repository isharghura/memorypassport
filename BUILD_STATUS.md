# BUILD_STATUS

Deadline 22:00 local. Branch `ishar`. Live: https://memory-passport-f1fb5efc.base44.app

## Completed
- Base44 app created (id `6b0a1baa99bc8d0df1fb5efc`), public site deployed, `BACKBOARD_API_KEY` stored as Base44 secret.
- Backboard memory API verified live (add/list/search/update/delete, assistant create/delete).
- Verified: custom `X-Passport-Token` header reaches Base44 functions intact; `base44 exec` invokes functions as the logged-in user.
- stdio MCP bridge + labeled test client (`connector/`), 16 tools, bundled single file.
- Docs: contract, architecture, security, business, demo, submission, roadmap.

## In progress
- Backend: entities, authz engine, Backboard provider, agent gateway, dashboard API.
- Frontend: landing, onboarding, dashboard (memory, instructions, apps, permissions, approvals, activity, tasks, settings).

## Blockers
- None. Stripe checkout needs a Stripe account connected to the Base44 app by a human → shipped an upgrade-intent reservation flow instead (no payment taken).

## Test results
_Pending first full run of `tests/acceptance.mjs`._

## Known limitations
- Free tier (2 apps, 250 memories) enforced server-side; Pro cannot be purchased yet (reservation only).
- Rate limiting is per function isolate (best-effort), not global.
- Email action only sends to allow-listed addresses that are registered users of the app (Base44 SendEmail restriction) — used with the team test inbox.
- `travel.book_stay` is a sandbox adapter (records a SandboxBooking; no real booking).
- Only stdio MCP; browser ChatGPT/Claude/Gemini are not supported (needs remote MCP + OAuth).
