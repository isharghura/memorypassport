# Business

## Positioning
**Switch your AI. Keep yourself.** Memory Passport is **a personal AI control center that runs on your computer**: a native macOS app with a menu bar item, an approvals inbox with native notifications, and one-click connection of local AI clients. The web app handles marketing, pricing, your account, downloads and the remote dashboard.

People now use several AI apps (Claude, ChatGPT, Codex, Cursor…). Each keeps its own siloed memory, or none, and none lets the user decide in one place what each app may see or do.

**"You already pay for AI. Make every AI you pay for work together."**

## Target customers (hypothesis)
1. **Multi-tool power users / developers**: use 2–5 AI clients daily and re-explain projects, preferences and constraints in each one.
2. **Freelancers and consultants**: keep per-client context separated and decide which agent sees which category.
3. **Privacy-conscious early adopters** who want agents to act (send email, book) only with explicit approval.

## Demand hypothesis (unvalidated)
- Users re-explain context when switching tools or starting fresh sessions; portable memory saves that time.
- As agents gain actions, users want one approval inbox and one kill switch rather than per-app settings.
- We have **no customers or traction yet**. Every claim here is a hypothesis to test.

## Competitive landscape (honest)
We did not invent portable memory or MCP memory servers.
- **[Supermemory](https://supermemory.ai)**: memory API plus consumer app/MCP for carrying memory across AI tools.
- **[Mem0](https://mem0.ai)**: memory layer for AI apps (developer-first; also offers OpenMemory MCP for local cross-client memory).
- Built-in memories in ChatGPT/Claude stay locked to one vendor.

**Our differentiation is the consumer control center around memory**, not memory storage:
- Per-app, per-category **permissions** (read/write, temporary grants, locked categories, global pause).
- **Approval inbox** for agent actions, bound to the exact params and executed server-side.
- **Conversational permission management**: "stop Cursor from reading my health notes" applies restrictions immediately; escalations need approval.
- **Task continuity**: objective, decisions and next steps handed off between agents.
- Activity log of what each agent read, wrote or requested.

Incumbents could add these features. Our bet is focus on the consumer control surface and on staying vendor-neutral.

## Pricing (hypothesis)
| | Free | Pro |
|---|---|---|
| Price | $0 | $9.99/mo or $79/yr |
| Connected apps | 2 | Unlimited |
| Memories | 250 | Unlimited (fair use) |
| Permissions, approval inbox, activity | ✓ | ✓ |
| Task continuity, conversational permission mgmt | ✓ | ✓ |
| More action adapters (future) | – | ✓ |
| **Security essentials: revoke, export, delete, pause** | **Always free** | **Always free** |

## Preliminary unit economics
Published prices (checked 2026-11-27):
- **OpenAI `text-embedding-3-large`**: $0.13 / 1M input tokens. [OpenAI pricing](https://developers.openai.com/api/docs/pricing), [model page](https://developers.openai.com/api/docs/models/text-embedding-3-large).
- **Backboard.io**: Free tier with $5 credits; Pro $9/month plus pay-as-you-go usage; memory included with every plan; model calls passed through at provider rates. [Backboard pricing](https://backboard.io/pricing), [pricing update](https://backboard.io/changelog/pricing-update-predictable-costs-visible-usage). **Per-memory-operation price: unknown** (not published in a form we could pin down; their [usage estimator](https://app.backboard.io/usage-estimator) also lists Starter $5 / Builder $20 / Scale $400 plans, which conflicts with the $9 page). Must confirm with Backboard.
- **Base44**: Free (25 message credits, 100 integration credits/mo); paid plans $16–$160/mo billed yearly ($20–$200 monthly). Email and LLM integrations consume integration credits. [Base44 pricing](https://base44.com/pricing), [credits docs](https://docs.base44.com/Account-and-billing/Credits).

Model per user per month. **Assumptions:** each memory op (store or search) embeds ~60 tokens; Backboard passes embeddings through at OpenAI list price; Backboard per-op overhead and Base44 per-invocation cost unknown → shown as a separate line, not included.

| Usage | Memory ops/mo | Embedding tokens | Embedding cost | Backboard overhead | Base44 per-user |
|---|---|---|---|---|---|
| Light | 50 | 3,000 | ≈ $0.0004 | unknown | unknown (fixed plan, amortized) |
| Medium | 500 | 30,000 | ≈ $0.004 | unknown | unknown |
| Heavy | 2,000 | 120,000 | ≈ $0.016 | unknown | unknown |

Takeaway: embedding cost is negligible. Margin depends on Backboard's per-op/storage pricing, Base44 integration credits (email ≈ 1 credit per send, import parsing ≈ 1 LLM call per import), and payment fees (Stripe standard ~2.9% + $0.30 ≈ $0.59 on $9.99). Free users must stay below the cost of fixed platform plans divided by user count; the 250-memory and 2-app caps limit that.

## Validating willingness to pay
- The in-app **Upgrade** flow records a real `UpgradeIntent` (email, plan monthly/yearly, optional note). No charge yet; users are told it is a reservation.
- Metrics: upgrade-intent rate among users who hit a Free limit, and monthly vs yearly preference.
- Next: convert reservations to paid with a Stripe checkout; interview the users who reserve.
- Leading activation signal: number of users connecting a **second** AI app (the moment portability matters).
