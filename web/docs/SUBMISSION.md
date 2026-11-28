# Submission

## Memory Passport — Switch your AI. Keep yourself.

People use several AI apps, and each one either forgets them or keeps memory locked inside its own walls. Agents are also starting to *act*, with no single place to see or limit what each one may do.

Memory Passport is a personal AI control center that runs on your computer. It is a native macOS app (Tauri, unsigned Apple-silicon preview) with a menu bar item showing connected apps, pending approvals and recent activity, plus a one-click Pause. It detects Claude Code, Claude Desktop, Cursor, Codex and Oh My Pi. With your consent it adds a local MCP connector to each one, merging configs with a backup and keeping tokens in the macOS Keychain.

Each app gets per-category read/write permissions. Memories live in Backboard.io with one namespace per user per category, so an app never searches a category it can't read. Agent actions arrive as native notifications that show no sensitive details. The inbox shows the exact recipient, subject and body, and on approval our server executes the stored params once, within 15 minutes, after re-checking permissions. Restrictions can also be made conversationally, and tasks can be handed off between agents. Enforcement is server-side, so quitting the app is not revoking access; Pause and revoke are.

Built on Base44 (entities, functions, auth, hosting, email) and Backboard (memory + semantic search).

Honest scope: we govern only memory and actions routed through Memory Passport, not the apps' native tools. No E2E encryption or compliance claims. Email goes only to an allow-listed test inbox; travel booking is a sandbox.

Business: freemium. Free covers 2 apps and 250 memories. Pro is $9.99/mo or $79/yr. Revoke, export, delete and pause stay free.

## Judge Q&A
1. **Who wants this? (Demand)**: People who use 2+ AI apps and re-explain themselves in each. That's a hypothesis: we have no users yet. Upgrade reservations and "second app connected" are the signals we instrumented.
2. **Isn't this Supermemory / Mem0? (Demand)**: They do portable/MCP memory well, and we didn't invent that. Our focus is the consumer control center on your desktop: per-app permissions, approval notifications and inbox, one-click client setup, and conversational permission changes.
3. **Why a desktop app? (Execution)**: The AI clients run locally. The app can configure them safely (consent, merge, backup, Keychain) and surface approvals natively. Enforcement still happens server-side, so the app is a control surface, not a single point of failure.
4. **Can you stop ChatGPT or Claude from reading my data? (Execution)**: Only through our gateway. Native tools and data already shared with a provider are outside our control, and quitting our app doesn't revoke anything. Pause and revoke do.
5. **How is isolation enforced? (Execution)**: Identity comes only from the hashed token. Every record is scoped by `owner_id`, and retrieval queries only the authorized per-user-per-category Backboard namespaces.
6. **What stops an agent from swapping the email after approval? (Execution)**: The approval binds the params hash. The server executes the stored params, single-use, within 15 minutes, after re-checking. The agent never resubmits.
7. **Why pay when I already pay for ChatGPT/Claude? (Business)**: You already pay for AI. We make every AI you pay for work together, and that value grows with each app you add. Security essentials stay free.
8. **Do the unit economics work? (Business)**: Embeddings cost ≈ $0.016 per heavy user per month at list price. Backboard per-op pricing is still unknown to us, and the platform's fixed cost dominates. See BUSINESS.md. The pricing is a hypothesis, and code signing ($99/yr Apple Developer Program) is a known upcoming cost.
