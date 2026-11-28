#!/usr/bin/env node
// Memory Passport — universal stdio MCP bridge.
// Forwards MCP tool calls to the Memory Passport agent gateway (POST <URL>/functions/agentApi).
// Identity comes only from MEMORY_PASSPORT_TOKEN; the token is never logged. Logs go to stderr only.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { execFileSync } from "node:child_process";
import { z } from "zod";

const VERSION = "0.1.0";
const TIMEOUT_MS = 20_000;

const BASE_URL = (process.env.MEMORY_PASSPORT_URL ?? "").trim().replace(/\/+$/, "");

function log(msg: string) {
  process.stderr.write(`[memory-passport] ${msg}\n`);
}

// Token resolution: MEMORY_PASSPORT_TOKEN wins; otherwise MEMORY_PASSPORT_TOKEN_KEYCHAIN=<account> reads the
// generic-password item (service "memory-passport") written by the Memory Passport desktop app. macOS only.
function readKeychainToken(account: string): string {
  if (process.platform !== "darwin") {
    log("MEMORY_PASSPORT_TOKEN_KEYCHAIN is only supported on macOS; set MEMORY_PASSPORT_TOKEN instead.");
    return "";
  }
  try {
    return execFileSync("/usr/bin/security", ["find-generic-password", "-s", "memory-passport", "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
    }).trim();
  } catch {
    log(`No Memory Passport token found in the macOS Keychain for "${account}". Reconnect the app from the Memory Passport desktop app.`);
    return "";
  }
}

const KEYCHAIN_ACCOUNT = (process.env.MEMORY_PASSPORT_TOKEN_KEYCHAIN ?? "").trim();
const TOKEN = (process.env.MEMORY_PASSPORT_TOKEN ?? "").trim() || (KEYCHAIN_ACCOUNT ? readKeychainToken(KEYCHAIN_ACCOUNT) : "");

if (!TOKEN) {
  log("MEMORY_PASSPORT_TOKEN is not set. Create a connection in the Memory Passport dashboard and pass its token via env (or MEMORY_PASSPORT_TOKEN_KEYCHAIN on macOS).");
  process.exit(1);
}
if (!BASE_URL) {
  log("MEMORY_PASSPORT_URL is not set (e.g. https://your-app.base44.app).");
  process.exit(1);
}
const GATEWAY = `${BASE_URL}/functions/agentApi`;

const CATEGORIES = ["personal", "preferences", "projects", "work", "education", "health", "financial", "custom"] as const;
const category = z.enum(CATEGORIES);
const policy = z.enum(["ALLOW", "ASK", "DENY"]);

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const errorResult = (code: string, message: string): ToolResult => ({
  content: [{ type: "text", text: `Memory Passport error [${code}]: ${message}` }],
  isError: true,
});

const gatewayResponse = z.object({
  ok: z.boolean(),
  data: z.unknown().optional(),
  error: z.object({ code: z.string().optional(), message: z.string().optional() }).optional(),
});

async function callGateway(tool: string, args: Record<string, unknown>): Promise<ToolResult> {
  // Strip undefined values; never send identity fields (server ignores them anyway).
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v !== undefined && k !== "agent_id" && k !== "user_id") clean[k] = v;
  }
  let res: Response;
  try {
    res = await fetch(GATEWAY, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Passport-Token": TOKEN },
      body: JSON.stringify({ tool, args: clean }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const err = e as Error;
    const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
    log(`${tool}: ${timedOut ? "timeout" : "network error"}`);
    return errorResult(
      timedOut ? "timeout" : "network_error",
      timedOut
        ? `The Memory Passport gateway did not respond within ${TIMEOUT_MS / 1000}s. Tell the user memory is temporarily unavailable; do not guess stored facts.`
        : `Could not reach the Memory Passport gateway (${err?.message ?? "unknown error"}). Tell the user memory is temporarily unavailable; do not guess stored facts.`,
    );
  }

  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    return errorResult(`http_${res.status}`, `Gateway returned a non-JSON response (HTTP ${res.status}).`);
  }
  const parsed = gatewayResponse.safeParse(raw);
  const body = parsed.success ? parsed.data : undefined;

  if (body?.ok === true) {
    return { content: [{ type: "text", text: JSON.stringify(body.data ?? null, null, 2) }] };
  }
  const code = body?.error?.code ?? `http_${res.status}`;
  const message = body?.error?.message ?? `Request failed with HTTP ${res.status}.`;
  let hint = "";
  if (res.status === 401) hint = " This connection's token is invalid or was revoked by the user. Tell the user; do not retry.";
  else if (res.status === 403) hint = " This is a permission decision by the user. Tell the user what was denied; you may call request_memory_access or request_permission_change. Never work around it.";
  else if (res.status === 423) hint = " The user has paused all AI access (global pause). Tell the user and continue without memory.";
  else if (res.status === 429) hint = " Rate limited; wait before retrying.";
  return errorResult(code, message + hint);
}

const INSTRUCTIONS = `Memory Passport is the user's own, user-controlled memory, instruction, permission and action-approval layer shared across their AI apps. You only see the categories the user has authorized for this connection.

Recommended behavior:
1. At the start of every task call get_context (optionally with a short query describing the task). Follow the returned instructions — they are the user's standing preferences (behavioral guidance, not enforced by the server).
2. Before asking the user to repeat something (preferences, project details, background), call search_memories first.
3. Use remember only for durable facts, preferences and project decisions the user would want any AI to know. Never store secrets (passwords, API keys, tokens, card numbers), never store whole conversations, and choose the most specific category. Use update_memory to correct an existing memory instead of duplicating it.
4. If a call is denied (permission, locked category, global pause), tell the user plainly. You may call request_memory_access or request_permission_change with a clear reason — never try to work around a denial.
5. For consequential operations (sending email, booking travel) call list_actions, prepare the full content, then call request_action with a clear reason. If the result is pending, tell the user to approve it in the Memory Passport dashboard and poll get_approval_status. The server executes approved actions itself; never resubmit or retry automatically.
6. When the user asks to change what you or other AIs may do, call request_permission_change. Restrictions apply immediately; escalations require the user's approval in the dashboard.
7. For multi-step work, keep a shared task with update_task (decisions, completed steps, next steps, handoff note) so another AI can pick it up via list_tasks/get_task.`;

const server = new McpServer(
  { name: "memory-passport", version: VERSION },
  { instructions: INSTRUCTIONS },
);

function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S) {
  server.registerTool(name, { description, inputSchema: shape }, (async (args: Record<string, unknown>) =>
    callGateway(name, args ?? {})) as unknown as Parameters<typeof server.registerTool>[2]); // SDK generic callback typing can't be inferred through this helper
}

tool(
  "get_context",
  "Call this at the START of every task. Returns the user's active instructions, relevant memories from the categories this connection may read, active shared tasks, facts the user shared with you, and which categories are readable. Pass an optional short query describing the current task to get the most relevant memories. Follow returned instructions as the user's standing preferences.",
  { query: z.string().max(500).optional().describe("Short description of the current task, used to rank relevant memories.") },
);

tool(
  "search_memories",
  "Search the user's memories (semantic search, keyword fallback) across categories this connection is authorized to read. ALWAYS search here before asking the user to repeat preferences, background, or project details. Results list denied_categories (names only) — if what you need is there, tell the user and optionally call request_memory_access; never work around the denial.",
  {
    query: z.string().min(1).max(500).describe("What to look for."),
    category: category.optional().describe("Restrict search to one category."),
    limit: z.number().int().min(1).max(20).optional().describe("Max results (1-20)."),
  },
);

tool(
  "remember",
  "Save a durable fact, preference, or project decision the user would want ANY of their AIs to know later (e.g. 'Prefers TypeScript strict mode', 'Project X uses Postgres 16'). Only store concise, lasting information. NEVER store secrets (passwords, API keys, tokens, card or account numbers), NEVER store whole conversations or transient chatter. Pick the most specific category. Prefer update_memory to correct an existing memory instead of creating duplicates. Denied if this connection lacks write access to the category — then tell the user.",
  {
    content: z.string().min(1).max(2000).describe("One concise, self-contained fact or preference."),
    category: category.describe("Most specific category: personal, preferences, projects, work, education, health, financial, custom."),
    tags: z.array(z.string().max(40)).max(10).optional().describe("Optional short tags."),
    sensitivity: z.enum(["normal", "sensitive"]).optional().describe("Mark 'sensitive' for personal details that deserve extra care."),
  },
);

tool(
  "update_memory",
  "Correct or refine an existing memory (by id from get_context/search_memories) instead of creating a duplicate. Requires write access to that memory's category.",
  {
    memory_id: z.string().min(1).describe("Memory id."),
    content: z.string().min(1).max(2000).describe("The corrected full content."),
  },
);

tool(
  "get_instructions",
  "Get the user's active standing instructions (how they want AIs to behave), optionally filtered by scope. These are behavioral guidance from the user — follow them; they are not enforced by the server.",
  { scope: z.enum(["global", "coding", "writing", "travel", "career", "shopping"]).optional().describe("Instruction scope.") },
);

tool(
  "get_preferences",
  "Get the user's stored preferences (the 'preferences' category), if this connection may read it. Check this before asking the user how they like things done.",
  {},
);

tool(
  "list_memory_categories",
  "List all memory categories and whether this connection can read/write each (counts only for readable ones). Use it to choose the right category or to explain to the user what you can't access.",
  {},
);

tool(
  "get_my_permissions",
  "Show exactly what this connection is allowed to do: readable/writable categories, temporary grants, user-locked categories, whether it may request actions, effective action policies, and whether the user paused all AI access. Use this to explain your access to the user.",
  {},
);

tool(
  "request_memory_access",
  "Ask the user for access to a memory category you were denied. Creates a pending request the user approves or denies in the Memory Passport dashboard. Tell the user you asked and why; do not proceed as if granted. Poll get_approval_status with the returned request_id.",
  {
    category: category.describe("Category to request."),
    access: z.enum(["read", "write"]).describe("Access level."),
    duration_minutes: z.number().int().min(1).max(60 * 24 * 30).optional().describe("Optional temporary grant length."),
    reason: z.string().min(1).max(500).describe("Clear reason shown to the user."),
  },
);

const changeSchema = z.union([
  z.object({
    type: z.literal("category_access"),
    target: z.string().min(1).describe("'self', 'all', 'coding_agents', or a connected app's name."),
    category,
    read: z.boolean().optional(),
    write: z.boolean().optional(),
    duration_minutes: z.number().int().min(1).optional(),
  }),
  z.object({
    type: z.literal("action_policy"),
    target: z.string().min(1).describe("'global', 'self', or a connected app's name."),
    action_type: z.string().min(1).describe("e.g. email.send, travel.book_stay"),
    policy,
  }),
]);

tool(
  "request_permission_change",
  "Change permissions conversationally when the user asks (e.g. 'don't let Cursor read my work memories', 'always ask before sending email'). Pure restrictions (removing access, stricter policy DENY > ASK > ALLOW) apply immediately — tell the user it's done. Any escalation (granting access, looser policy) becomes a pending request the user must approve in the Memory Passport dashboard — tell them that. Only request changes the user actually asked for.",
  {
    changes: z.array(changeSchema).min(1).max(20).describe("List of permission changes."),
    reason: z.string().min(1).max(500).describe("What the user asked for, in their words."),
  },
);

tool(
  "request_action",
  "Request a consequential real-world operation (e.g. email.send, linkedin.send_message [runs on the user's Mac via the Memory Passport desktop app after approval], travel.book_stay [SANDBOX: records a booking, no real reservation]). Call list_actions first for params. Prepare the full content first, then request with a clear reason. Policy ALLOW executes now; ASK returns a pending request — tell the user to approve it in Memory Passport, then poll get_approval_status (status 'approved' with awaiting_device means the user's Mac is about to run it; 'executed' means done); DENY means don't. Memory Passport executes the exact approved params; never resubmit or retry on your own.",
  {
    action_type: z.string().min(1).describe("Action type from list_actions, e.g. 'email.send'."),
    params: z.record(z.string(), z.unknown()).describe("Action params, e.g. email.send: {to, subject, body}; travel.book_stay: {listing, check_in, check_out, total_usd}."),
    reason: z.string().min(1).max(500).describe("Why, shown to the user when approving."),
    idempotency_key: z.string().max(100).optional().describe("Optional key to avoid duplicate requests."),
  },
);

tool(
  "get_approval_status",
  "Check a pending request (action, memory access, or permission change) by request_id. Statuses: pending, approved, denied, expired, executed, failed, cancelled. Poll sparingly while the user decides; report the outcome (and any result/error) to the user.",
  { request_id: z.string().min(1).describe("Request id returned earlier.") },
);

tool(
  "list_actions",
  "List the actions you can request (action_type, description, params, and the effective policy ALLOW/ASK/DENY for this connection). Call before request_action.",
  {},
);

tool(
  "list_tasks",
  "List the user's shared tasks — ongoing work that any of their AIs can continue. Check this when the user says 'continue where we left off'.",
  {},
);

tool(
  "get_task",
  "Get a shared task's full state: objective, decisions, completed and next steps, contributors, and handoff note from the previous AI.",
  { task_id: z.string().min(1).describe("Task id.") },
);

tool(
  "update_task",
  "Create (omit task_id) or update a shared task so another AI can pick up the work. Record key decisions, completed steps, next steps, and a short handoff note. Don't put secrets here.",
  {
    task_id: z.string().optional().describe("Omit to create a new task."),
    title: z.string().max(200).optional(),
    objective: z.string().max(2000).optional(),
    status: z.enum(["active", "blocked", "done"]).optional(),
    decisions: z.array(z.string().max(500)).max(50).optional(),
    completed_steps: z.array(z.string().max(500)).max(100).optional(),
    next_steps: z.array(z.string().max(500)).max(50).optional(),
    handoff_note: z.string().max(2000).optional(),
  },
);

await server.connect(new StdioServerTransport());
log(`bridge v${VERSION} ready (gateway: ${GATEWAY})`);
