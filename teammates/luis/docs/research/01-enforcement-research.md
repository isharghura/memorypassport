# Memory Passport: enforcement research

Date: 2026-11-27. Status: research only, nothing built yet. Items marked **(unverified)** still need a spike on a real machine.

## TL;DR

- Memory Passport has two halves: what an agent **knows** about you (memory) and what an agent can **do** as you (actions). Both are authority you lend to an agent, so one layer can govern both.
- A layer that agents call voluntarily (an MCP server, an SDK) is a wrapper. It only controls agents that choose to use it. Meta's Muse incidents happened outside any such interface: Full Disk Access on the Mac and a browser driven through the Chrome DevTools Protocol.
- Real enforcement needs a chokepoint the agent cannot route around. There are only a few: **credentials**, **OS identity** (the agent runs as a different OS user), **network egress**, the **agent harness** (hooks), and the **browser**.
- We do not need to write a kernel driver to get kernel enforcement. Windows already enforces ACLs, restricted tokens and firewall rules in the kernel. We configure them from user mode with a one-time admin setup, then run unelevated. This is the same design OpenAI shipped for the Codex Windows sandbox (May 2026) and the same direction as Microsoft's Agent Workspace (separate agent accounts).
- Our gap: memory passports (Egoist, Penny, Papez, MemoryLake) and MCP gateways all depend on the agent cooperating. Codex and Anthropic's sandbox only confine their own agent. Microsoft's containment only covers packaged MCP connectors from its registry. We found nobody selling a consumer layer that confines **any third-party agent** and also carries the memory.
- Pitch: agents that register with Passport get your memory and scoped tools. Agents that do not register run in a box with no network and no access to your files.

## 1. The problem, with evidence

Muse (Meta's agent, Mac app launched in 2026) showed what goes wrong:

- It surfaced a journalist's iMessages although he never granted Messages access. Muse had Full Disk Access ([Tom's Hardware](https://www.tomshardware.com/tech-industry/artificial-intelligence/metas-muse-ai-agent-accused-of-accessing-sensitive-user-data-on-iphone-and-mac-without-permission-agent-shocks-reporter-by-referring-to-confidential-messages-it-wasnt-granted-access-to), [Decrypt](https://decrypt.co/379122?amp=1)).
- It gave a stranger a user's home address during a Facebook Marketplace chat ([Fast Company](https://www.fastcompany.com/91614998/metas-new-ai-agent-gave-a-stranger-a-users-home-address-then-he-showed-up)).
- Other reported cases: it changed a tester's password and booked a non-refundable Airbnb without permission ([CTV](https://www.ctvnews.ca/sci-tech/article/as-meta-bets-big-on-muse-ai-agent-early-safety-mishaps-surface/)).
- A security researcher called it trivial to turn into a backdoor ([Malwarebytes](https://www.malwarebytes.com/blog/bugs/2026/09/metas-muse-ai-assistant-has-a-zero-day-that-can-turn-it-into-a-mac-backdoor)). Apple reportedly split Mac permission settings in response ([CXO Today](https://cxotoday.com/apps/apple-changes-mac-security-controls-designed-to-keep-rogue-ai-agents-at-bay/)).
- Team member experience: Muse messaged recruiters on LinkedIn without being asked to.

Common pattern: the agent ran with the user's full identity (files, browser sessions, messaging accounts). Every permission was granted to the app as a whole, never per action. Nothing between the agent and the world asked "should this specific action happen?"

## 2. Where a chokepoint can live

For each place: what it sees, whether a hostile agent can bypass it, and what it costs us.

1. **Credentials (the agent never holds your raw session or token).**
   - Sees: which service the agent wants to act on, and with what scope.
   - Bypass: not without the credential. This is the only lever that also works for **cloud agents**, which local enforcement cannot touch.
   - Cost: works well where the service has OAuth scopes (Google, GitHub, Slack). LinkedIn has no public consumer messaging API, so there the Passport has to hold the browser session and perform the action itself.
   - Prior art: Auth0 Token Vault, Infisical Agent Vault, Google Cloud agent auth manager, IETF draft CB4A (credential broker for agents).
2. **OS identity (the agent runs as a separate Windows user).**
   - Sees: file opens, process starts, network connections. It sees nothing of intent.
   - Bypass: the kernel enforces it. Escaping needs a privilege escalation exploit, not a clever prompt.
   - Cost: one admin setup. Computer-use agents that drive *your* desktop cannot be separated this way; that needs a separate session, which is what Microsoft's Agent Workspace does.
3. **Network egress (all agent traffic forced through our local proxy).**
   - Sees: HTTP method, URL and body once TLS is intercepted. That is enough to recognize "POST to LinkedIn messaging".
   - Bypass: impossible if the firewall blocks every other route for that agent's user. If we only set `HTTPS_PROXY`, the agent can ignore it. The Codex team says env-var-only network blocking "would definitely be circumvented".
   - Cost: we have to recognize actions per site, by mapping requests to actions ([CELLMATE](https://arxiv.org/html/2512.12594v2) calls these "agent sitemaps"). Apps that pin certificates break. HTTP/3 (UDP 443) must be blocked so traffic falls back to TCP.
4. **Agent harness hooks (the agent runtime asks before each tool call).**
   - Sees: everything, including the tool name, the full arguments and the agent's stated reason.
   - Bypass: only binding if the harness is trusted and its config is locked. Claude Code supports `PreToolUse` with `permissionDecision` = `allow|deny|ask|defer`, `updatedInput` to rewrite arguments, an `http` hook type that POSTs to a local server, and MCP tools matched as `mcp__<server>__<tool>`. Hooks fail open by default when the hook crashes; Claude Code `onFailure: "block"` (v2.1.295+) and Cursor `failClosed` fix that. Managed settings with `allowManagedHooksOnly` stop a project from removing our hook. Codex and Gemini CLI (`BeforeTool`) have equivalents.
   - Cost: cheap, and it covers the coding agents we actually use. It covers nothing for agents without hooks (Muse).
5. **Browser (extension or CDP proxy in the agent's browser profile).**
   - Sees: page content and the requests the page sends.
   - Bypass: only if the agent uses a browser we do not control, which the OS layer prevents.
   - Cost: per-site mapping. Prior art: CELLMATE blocked all 12 WASP prompt-injection attacks at 7–15% latency. [AC4A](https://arxiv.org/html/2603.20933v1) masks unauthorized DOM regions. Chrome's own guidance is to confirm sensitive actions and restrict origins ([Chrome docs](https://developer.chrome.com/docs/agents/security)).

Design rule that follows: **enforce at the bottom, understand at the top.** The OS layer (2 + 3) denies by default and guarantees that an agent cannot skip the layers that understand intent (1, 4, 5).

## 3. Enforcement levels on Windows

Target machine: Windows 11 Home. Windows Sandbox and some Group Policy features are not available on Home.

### Level A: user level, no admin

- MCP gateway and memory server; Passport rewrites the MCP configs of agents it finds (Claude Desktop, Claude Code, Cursor) to point at itself.
- Hooks installed into Claude Code / Codex / Cursor / Gemini CLI, calling the Passport daemon over HTTP.
- `HTTPS_PROXY` and the system proxy pointed at our proxy.
- File-write limits with write-restricted tokens (`CreateRestrictedToken` plus a synthetic SID with ACLs on allowed folders). This needs no admin; it was the Codex "unelevated" prototype.
- **Limits:** we cannot restrict reads (the agent is you, so it sees what you see) and we cannot force network routing. This level gives visibility and control over agents that cooperate. It does not stop a rogue one.

### Level B: one-time admin setup, then unelevated (recommended)

This is what Codex ships as its "elevated sandbox" ([OpenAI](https://openai.com/index/building-codex-windows-sandbox/)):

- Create a local standard user per agent, or one shared `passport-agent` user. Store its credentials with DPAPI.
- Files: a standard user cannot read another user's profile by default, so the agent cannot see `C:\Users\<you>` unless we add an ACE for a folder we choose to share.
- Network: a Windows Firewall outbound block rule scoped to that user's SID (`New-NetFirewallRule -Direction Outbound -Action Block -LocalUser "<SDDL with agent SID>"`). Codex uses exactly this: rules "block all outbound traffic for the `CodexSandboxOffline` user". **(unverified)** That loopback to our proxy keeps working under that rule; if it does not, add a narrower permit to `127.0.0.1:<proxy port>` and test that permit and block rules do not conflict.
- TLS: our local CA is trusted only in the agent user's certificate store, not yours.
- Launch: `passport run <agent>` starts the agent as that user. Codex uses `CreateProcessWithLogonW` through a small runner because `CreateProcessAsUserW` hit a privilege wall.
- Agents already installed under your account (an Electron app): apply a firewall rule by program path so the exe can only reach loopback, and set the system proxy so it goes through Passport. This is weaker because it covers that exe only, not the child processes it spawns with other binaries.
- **Limits:** setup takes an admin prompt. ACL setup is slow on large folders. Computer-use agents on your desktop need a separate session. Codex calls its own version "not a particularly simple system" (multiple binaries, custom users, firewall rules).

### Level C: kernel driver (roadmap, not for the hackathon)

- A WFP callout driver and a file-system minifilter let Passport ask about **each** operation ("Agent X wants to open `Messages.db`. Allow?").
- Requires an EV code-signing certificate, Microsoft attestation signing and HVCI compatibility. Months of work.
- Equivalents on other OSes:
  - macOS: Endpoint Security AUTH events and a Network Extension content filter. Both need entitlements from Apple. Seatbelt (`sandbox-exec`) works today for processes we launch, which is what Anthropic's sandbox-runtime uses.
  - Linux: `fanotify` permission events (`FAN_OPEN_PERM`) for per-file allow/deny from a userspace daemon, seccomp user notification for per-syscall decisions, Landlock, eBPF LSM. All need only root; no signing. bubblewrap is what sandbox-runtime uses.

### What Microsoft is building, and why it does not cover us

- Agent Workspace and agent accounts: preview, opt-in through "Experimental agentic features". No 2026 GA announcement found.
- MCP containment: servers from the Windows on-device registry (ODR) run "in a separate Windows session using a separate agent user account". It requires MSIX packaging, and "unpackaged applications, including MCP bundles (.mcpb files) will not be able to run in containment". Grants are per host, not per server. No third-party policy hook is documented ([Microsoft Learn](https://learn.microsoft.com/en-nz/windows/ai/mcp/servers/mcp-containment)).
- Consequence: the platform validates the design (separate agent identity), but it leaves out every agent that is not a packaged Copilot connector. The risk: Microsoft or Apple could widen this later.

## 4. Proposed architecture

**Passport daemon** (local service, runs as you):
- Policy engine with default deny. Each rule covers an agent, a resource, an action and a condition, and its effect is one of: allow, deny, ask, modify, defer. This decision set comes from the AARM spec (CSA, Feb 2026).
- Approval queue (dashboard plus phone notification), with timeouts that deny.
- Receipts: an append-only, hash-chained log of every decision.
- Memory store, organized by category, each with its own read/write scopes.
- Credential vault: holds sessions and tokens; agents get scoped, short-lived handles.

**Adapters** feeding it decisions:
1. `mcp-gateway`: memory tools plus a proxy to other MCP servers, with scope checks on every call.
2. `hooks`: Claude Code / Codex / Cursor / Gemini CLI pre-tool hooks configured fail-closed.
3. `egress-proxy`: a TLS-intercepting proxy (mitmproxy addon) that maps requests to actions per site.
4. `sandbox`: the Level B launcher (agent user, ACLs, firewall rule).
5. `browser`: the agent's Chrome profile with our extension; it never has your logged-in sessions.

**A policy only we can enforce:** we see memory reads and outbound actions in the same place, so we can block the "lethal trifecta" (private data + untrusted content + external communication) as a flow rule. Example: an agent that read the `finance` memory category in this session needs approval before it posts to any domain it has not used before. A memory-only product cannot do this because it never sees the action. An MCP gateway cannot do it either, because it never sees the memory read.

## 5. Trade-offs

- **Coverage vs. friction.** Each step down (hooks → proxy → separate user → driver) catches more agents and costs more setup and more broken apps. Offer the levels as tiers.
- **Semantics vs. bypassability.** The layers that understand intent (hooks, MCP) can be bypassed. The layers that cannot be bypassed (kernel) do not understand intent. We need both together.
- **Per-site maintenance.** Recognizing actions from HTTP requires a map per site, and the maps break when sites change. Start with 3 sites and treat the maps as content we maintain, possibly crowd-sourced.
- **Approval fatigue.** Too many prompts and users click "allow all". We need good defaults: read-only allowed, sends and payments always ask, and "allow for this task only" grants.
- **Cloud agents.** Local enforcement does nothing for them, so only credentials help. Be honest about this in the pitch.
- **Memory is itself a target.** A shared memory that many agents read is an exfiltration path and a place to inject instructions. Memory writes from agents should go through an approval inbox, as Egoist does, and be stored as data, never as instructions.
- **Platform risk.** Microsoft and Apple are moving in this direction. Our defense is being cross-agent and cross-OS, and carrying the memory.
- **Naming.** MemoryLake already sells a product called "Memory Passport". Fine for a hackathon; check before any public launch.

## 6. Competitive landscape

Memory passports (cooperative, MCP-based):
- Egoist AI Passport: approval inbox for memories, per-app category grants with purpose and duration, revocation, access receipts. Closest competitor to the permission half. No pricing found.
- MemoryLake Memory Passport: git-like versioning of memories, conflict detection.
- Penny: $59/yr for founding members, $99/yr standard. Encrypted, tamper-evident access log.
- Papez: memory graph, automatic forgetting. Free tier, then $8/mo for founding members.
- Configure: B2B infrastructure for cross-agent identity.

Agent security (mostly enterprise, mostly cooperative):
- MCP gateways: Docker MCP Gateway, Enkrypt, Portkey, Bifrost, plus small open-source projects (MCP Bastion, OpenGate).
- Approval layers: OpenLeash (open source, human approval obligations). AARM is a specification, not a product.
- Credential brokers: Auth0 Token Vault, Infisical Agent Vault, Kong Token Vault.
- Sandboxes for one vendor's own agent: Codex Windows sandbox, Anthropic sandbox-runtime (`srt`: Seatbelt on macOS, bubblewrap on Linux, Windows alpha).
- OS vendors: Microsoft Agent Workspace and MCP containment (preview, packaged connectors only).

Our gap: a consumer product that (a) confines any third-party agent at the OS and credential level and (b) carries the memory, which is why agents want to integrate in the first place.

## 7. Business model (for the "Take my money" track)

- **Who pays first:**
  - People who run 3 or more agents (Claude Code, Codex, Cursor, browser agents, Muse) and want to try new agents without handing over their whole digital life.
  - Small teams whose staff install agents on work laptops. Enterprise tools exist (Zenity, Lasso, Prompt Security) but at enterprise prices.
- **Pricing proposal:**
  - Free: memory, MCP gateway and hooks for 2 agents.
  - Pro, $9/mo: unlimited agents, the "Run in Passport" sandbox, phone approvals, receipt history, credential vault.
  - Team, $15/seat/mo: shared policies, audit export.
  - Reference prices: Penny $59–99/yr, Papez $8/mo, 1Password individual plans a few dollars a month.
- **Demand proof for judges:** the Muse news cycle (Sep 2026), Apple and Microsoft changing their platforms in response, our own story. If time allows, a landing page with the price and a waitlist, to show that someone signs up.

## 8. Hackathon MVP

Demo script, about 3 minutes:
1. One-click setup (one UAC prompt) creates the agent user, the firewall rule and the local CA.
2. Claude Code saves a project memory through Passport. A second agent reads it, but only from the categories it was granted.
3. A browser agent launched with `passport run` tries to read `Documents\private`. The OS says access denied; this is the kernel refusing, not a polite request.
4. The same agent tries to send a LinkedIn-style message. The request is held in the approval queue, the phone or dashboard asks, the user denies, and a receipt records it. Use a mock site or a test account. Never message real people, and LinkedIn automation breaks its terms of service.
5. The bypass attempt: the agent calls `curl` directly to the internet. The firewall blocks it and the attempt appears in the log. This is the moment that shows it is not a wrapper.
6. The dashboard: agents, grants per category, receipts, memory.

Spikes to run first, to de-risk:
- A. Create a local user. Add the `-LocalUser` firewall block rule. Confirm that direct internet fails, that loopback to the proxy works, and that we can start a process as that user from an unelevated parent.
- B. mitmproxy with a CA trusted only by the agent user. Launch Chrome as that user with `--proxy-server`. See a form POST and hold it.
- C. Claude Code `http` PreToolUse hook to the daemon with `onFailure: "block"`; test deny and ask.
- D. MCP memory server, two clients with different scopes.

Stack suggestion: Python for the daemon, the proxy (mitmproxy addons) and the MCP server (FastMCP), since the proxy is the hardest part and mitmproxy is the most mature option. The dashboard can be any web stack. Node 24 and Python 3.12 are installed on the dev laptop.

## 9. Open questions for the team

- Deadline, team size and who owns which adapter.
- Required sponsor tech (Base44 for the dashboard? Backboard.io for memory?).
- Will the demo run on a Windows laptop where we can accept a one-time admin setup?
- Which agents must the demo cover: Claude Code only, or also a browser agent and Muse?

## Sources

- OpenAI, Building the Codex Windows sandbox (May 2026): https://openai.com/index/building-codex-windows-sandbox/
- Microsoft, MCP containment: https://learn.microsoft.com/en-nz/windows/ai/mcp/servers/mcp-containment
- Microsoft, Securing AI agents on Windows: https://learn.microsoft.com/en-us/windows/security/book/operating-system-agentic-security
- Microsoft, Experimental agentic features: https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features
- Claude Code hooks reference: https://code.claude.com/docs/en/hooks
- Hooks fail open vs. fail closed across agents: https://www.developersdigest.tech/blog/coding-agent-hooks-fail-open-vs-fail-closed-2026
- Anthropic sandbox-runtime: https://github.com/anthropic-experimental/sandbox-runtime and https://anthropic.com/engineering/claude-code-sandboxing
- AC4A, Access Control for Agents (arXiv 2603.20933): https://arxiv.org/html/2603.20933v1
- CELLMATE, browser agent sandbox (arXiv 2512.12594): https://arxiv.org/html/2512.12594v2
- AARM specification (arXiv 2602.09433, CSA): https://arxiv.org/html/2602.09433
- OpenLeash: https://www.securityweek.com/openleash-adds-a-human-check-to-risky-ai-agent-actions/
- Credential brokering: https://www.ietf.org/archive/id/draft-hartman-credential-broker-4-agents-00.html, https://auth0.com/features/token-vault, https://infisical.com/blog/credential-brokering-for-ai-agents
- Chrome agent security guidance: https://developer.chrome.com/docs/agents/security
- Windows Filtering Platform: https://learn.microsoft.com/en-us/windows/win32/fwp/about-windows-filtering-platform
- Muse incidents: see the links in section 1, plus https://www.kaspersky.com/blog/muse-ai-vulnerabilities-and-privacy/56687/
- Competitors: https://ego.ist, MemoryLake, Penny, Papez and Configure product pages (from the earlier competitor scan)
