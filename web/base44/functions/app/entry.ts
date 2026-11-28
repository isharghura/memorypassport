// Dashboard API. Base44 user auth required; every op is scoped to the signed-in user's id.
// Errors are returned as HTTP 200 { ok:false, error:{code,message} } (except 401/405) so the SDK surfaces the body.
import { createClientFromRequest } from "npm:@base44/sdk";
import { secrets } from "base44:runtime";
import { ACTIONS } from "../../shared/actions.ts";
import { catLabel, logActivity } from "../../shared/activity.ts";
import { applyChanges, approvalView, claimLocalAction, completeLocalAction, executeApprovedAction, type ResolvedChange } from "../../shared/approvals.ts";
import { CATEGORIES, isCategory, isGrantLive, POLICIES, PRESETS, SENSITIVE_CATEGORIES } from "../../shared/authz.ts";
import { generateToken, sha256Hex } from "../../shared/crypto.ts";
import {
  ApiError, assertMemoryQuota, createMemory, deleteMemory, FREE_LIMITS, normalizeContent, updateMemory, validCategory, validContent,
  validSensitivity, validTags,
} from "../../shared/memories.ts";
import { BackboardProvider, keywordSearch } from "../../shared/memoryProvider.ts";
import { ALL_ENTITIES, CACHEABLE, ensureSettings, setPolicy, Store, type Rec } from "../../shared/store.ts";

const BASE_URL = "https://memory-passport-f1fb5efc.base44.app";
const CLIENT_TYPES = ["claude-code", "claude-desktop", "codex", "cursor", "omp", "test-client", "other"];
const SCOPES = ["global", "coding", "writing", "travel", "career", "shopping"];
const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const USER_ACTOR = "You";

type Args = Record<string, unknown>;
interface Ctx { store: Store; user: { id: string; email: string; full_name?: string }; provider: BackboardProvider; base44: any }

const bad = (msg: string) => new ApiError(400, "validation", msg);
function str(a: Args, k: string, max: number, required = false): string | undefined {
  const v = a[k];
  if (v === undefined || v === null || v === "") {
    if (required) throw bad(`${k} is required`);
    return undefined;
  }
  if (typeof v !== "string" || v.length > max) throw bad(`${k} must be a string ≤ ${max} chars`);
  return v.trim();
}
function catList(v: unknown, k: string): string[] {
  if (!Array.isArray(v) || v.some((c) => !isCategory(c))) throw bad(`${k} must be an array of categories: ${CATEGORIES.join(", ")}`);
  return [...new Set(v as string[])];
}
function strip(r: Rec) {
  const { owner_id: _o, token_hash: _t, ...rest } = r;
  return rest;
}
async function mustGet(c: Ctx, entity: Parameters<Store["get"]>[0], id: unknown): Promise<Rec> {
  const r = await c.store.get(entity, id);
  if (!r) throw new ApiError(404, "not_found", `${entity} not found`);
  return r;
}
/** Create namespaces sequentially before parallel adds, so parallel writes never race namespace creation. */
async function ensureNamespaces(c: Ctx, cats: string[]) {
  for (const cat of new Set(cats)) await c.provider.ensureNamespace(cat);
}
async function cancelPending(c: Ctx, agentId: string) {
  for (const r of await c.store.list("ApprovalRequest", { agent_id: agentId, status: "pending" })) {
    await c.store.claim("ApprovalRequest", r.id, { status: "pending" }, { status: "cancelled", decided_at: new Date().toISOString() });
  }
}
async function expireStale(c: Ctx, rows: Rec[]): Promise<Rec[]> {
  const now = Date.now();
  return Promise.all(rows.map(async (r) => {
    if (r.status === "pending" && r.expires_at && Date.parse(r.expires_at) < now) {
      await c.store.claim("ApprovalRequest", r.id, { status: "pending" }, { status: "expired" });
      return { ...r, status: "expired" };
    }
    return r;
  }));
}
async function runPool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  }));
  return out;
}

// ---- import heuristics ----
const KEYWORDS: [string, RegExp][] = [
  ["financial", /\b(budget|salary|\$|usd|cad|bank|invest|income|rent|price|cost|debt|loan|tax)/i],
  ["health", /\b(allerg|diet|doctor|medic|health|sleep|exercise|vegetarian|vegan|injur|therapy)/i],
  ["education", /\b(degree|university|college|course|studied|school|certif|bootcamp)/i],
  ["work", /\b(job|work|career|role|manager|team|company|employer|resume|interview|engineer)/i],
  ["projects", /\b(project|building|repo|app|startup|side project|prototype|launch)/i],
  ["preferences", /\b(prefer|like|love|hate|favorite|favourite|always|never|style|concise|tone)/i],
];
function heuristicItems(text: string) {
  return text.split(/\r?\n|(?<=[.!?])\s+(?=[A-Z])/).map((l) => l.replace(/^[-*•\d.)\s]+/, "").trim()).filter((l) => l.length >= 4)
    .slice(0, 200).map((content) => {
      const category = KEYWORDS.find(([, re]) => re.test(content))?.[0] ?? "personal";
      return { content: content.slice(0, 4000), category, sensitivity: SENSITIVE_CATEGORIES.includes(category as never) ? "sensitive" : "normal" };
    });
}

const OPS: Record<string, (c: Ctx, a: Args) => Promise<unknown>> = {
  async bootstrap(c) {
    const settings = await ensureSettings(c.store, c.user.email);
    const [memories, agents, pending, recent] = await Promise.all([
      c.store.count("Memory", { status: "active" }),
      c.store.list("Agent", {}, "-created_date", 100),
      c.store.count("ApprovalRequest", { status: "pending" }),
      c.store.list("Activity", {}, "-created_date", 10),
    ]);
    return {
      user: { id: c.user.id, email: c.user.email, full_name: c.user.full_name ?? "" },
      settings: strip(settings),
      counts: { memories, agents: agents.filter((a) => a.status === "active").length, pending },
      agents: agents.map(strip),
      recent_activity: recent.map(strip),
      limits: { plan: settings.plan ?? "free", ...FREE_LIMITS },
    };
  },
  /** Cheap live-state poll (1–2 entity reads): pause flag, pending approvals, and per-entity revisions so pages refetch only on change. */
  async pulse(c) {
    const s = await c.store.first("PassportSettings");
    const rows = await expireStale(c, await c.store.list("ApprovalRequest", { status: "pending" }, "-created_date", 50));
    const approved = await c.store.list("ApprovalRequest", { status: "approved" }, "-created_date", 50);
    return {
      paused: !!s?.global_pause,
      pending: rows.filter((r) => r.status === "pending").map(approvalView),
      // approved actions that only the user's desktop app can execute (see local_actions.claim)
      local_ready: approved.filter((r) => r.kind === "action" && ACTIONS[r.action_type]?.local).map((r) => ({ id: r.id, action_type: r.action_type, agent_name: r.agent_name })),
      revs: Object.fromEntries(CACHEABLE.map((e) => [e, String(s?.[`rev_${e}`] ?? "0")])),
    };
  },
  // ---- device-executed actions (desktop app) ----
  async "local_actions.claim"(c, a) {
    return claimLocalAction(c.store, a.id);
  },
  async "local_actions.complete"(c, a) {
    return { approval: approvalView(await completeLocalAction(c.store, a.id, a.ok, a.detail)) };
  },

  // ---- memories ----
  async "memories.list"(c, a) {
    const status = str(a, "status", 20) ?? "active";
    if (!["active", "archived", "all"].includes(status)) throw bad("status must be active, archived or all");
    const category = a.category === undefined || a.category === null || a.category === "" ? undefined : validCategory(a.category);
    const q: Record<string, unknown> = {};
    if (status !== "all") q.status = status;
    if (category) q.category = category;
    let rows = await c.store.list("Memory", q, "-updated_date", 2000);
    const text = str(a, "q", 200)?.toLowerCase();
    if (text) rows = rows.filter((m) => `${m.content} ${(m.tags ?? []).join(" ")}`.toLowerCase().includes(text));
    return { memories: rows.map(strip) };
  },
  async "memories.create"(c, a) {
    const settings = await c.store.first("PassportSettings");
    const r = await createMemory(c.store, c.provider, settings, { content: a.content, category: a.category, tags: a.tags, sensitivity: a.sensitivity, source_app: USER_ACTOR, source_agent_id: null });
    await logActivity(c.store, { actor: USER_ACTOR, type: "memory.write", summary: `You stored a memory in ${catLabel(r.memory.category)}`, outcome: "info", details: { memory_id: r.memory.id } });
    return { memory: strip(r.memory), deduplicated: r.deduplicated };
  },
  async "memories.update"(c, a) {
    const mem = await mustGet(c, "Memory", a.id);
    const patch: Record<string, unknown> = {};
    if (a.content !== undefined) patch.content = validContent(a.content);
    if (a.category !== undefined) patch.category = validCategory(a.category);
    if (a.tags !== undefined) patch.tags = validTags(a.tags);
    if (a.sensitivity !== undefined) patch.sensitivity = validSensitivity(a.sensitivity, String(patch.category ?? mem.category));
    if (a.status !== undefined) {
      if (a.status !== "active" && a.status !== "archived") throw bad("status must be active or archived");
      if (a.status === "active" && mem.status !== "active") await assertMemoryQuota(c.store, await c.store.first("PassportSettings"));
      patch.status = a.status;
    }
    const m = await updateMemory(c.store, c.provider, mem, patch as never);
    await logActivity(c.store, { actor: USER_ACTOR, type: "memory.write", summary: `You edited a memory in ${catLabel(m.category)}`, outcome: "info", details: { memory_id: m.id } });
    return { memory: strip(m) };
  },
  async "memories.delete"(c, a) {
    const mem = await mustGet(c, "Memory", a.id);
    await deleteMemory(c.store, c.provider, mem);
    await logActivity(c.store, { actor: USER_ACTOR, type: "memory.delete", summary: `You deleted a memory in ${catLabel(mem.category)}`, outcome: "info", details: { memory_id: mem.id } });
    return { deleted: true, id: mem.id };
  },
  async "memories.search"(c, a) {
    const query = str(a, "query", 500, true)!;
    const r = await c.provider.search([...CATEGORIES], query, 20);
    return { memories: r.memories.map(strip), retrieval: r.retrieval };
  },
  async "memories.share"(c, a) {
    const mem = await mustGet(c, "Memory", a.id);
    if (!Array.isArray(a.agent_ids) || a.agent_ids.length > 50) throw bad("agent_ids must be an array");
    const agents = await c.store.list("Agent");
    const ids = [...new Set(a.agent_ids as string[])];
    if (ids.some((id) => !agents.some((ag) => ag.id === id))) throw bad("unknown agent id");
    const m = await c.store.update("Memory", mem.id, { shared_agent_ids: ids }, mem);
    await logActivity(c.store, { actor: USER_ACTOR, type: "memory.share", summary: `You shared one ${catLabel(mem.category)} fact with ${ids.length} app(s)`, outcome: "info", details: { memory_id: mem.id, agent_ids: ids } });
    return { memory: strip(m) };
  },
  async "memories.export"(c) {
    const [mems, ins] = await Promise.all([c.store.list("Memory", {}, "created_date", 5000), c.store.list("Instruction", {}, "created_date", 1000)]);
    return {
      format: "memory-passport/v1",
      exported_at: new Date().toISOString(),
      memories: mems.map((m) => ({ content: m.content, category: m.category, tags: m.tags ?? [], sensitivity: m.sensitivity, status: m.status, source_app: m.source_app, created_date: m.created_date })),
      instructions: ins.map((i) => ({ text: i.text, scope: i.scope, active: i.active })),
    };
  },

  // ---- import ----
  async "import.parse"(c, a) {
    const text = str(a, "text", 20000, true)!;
    try {
      const res = await c.base44.asServiceRole.integrations.Core.InvokeLLM({
        prompt: `Split the user's pasted notes about themselves into atomic, self-contained memory facts (max 200). ` +
          `Assign each a category from: ${CATEGORIES.join(", ")}. Mark health and financial facts as "sensitive", others "normal". ` +
          `Do not invent facts. Keep wording close to the original.\n\n<notes>\n${text}\n</notes>`,
        response_json_schema: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: {
                type: "object",
                properties: { content: { type: "string" }, category: { type: "string", enum: [...CATEGORIES] }, sensitivity: { type: "string", enum: ["normal", "sensitive"] } },
                required: ["content", "category", "sensitivity"],
              },
            },
          },
          required: ["items"],
        },
      });
      const obj = typeof res === "string" ? JSON.parse(res) : res;
      const items = (obj?.items ?? obj?.data?.items ?? []) as Rec[];
      const clean = items.filter((i) => typeof i?.content === "string" && i.content.trim()).slice(0, 200).map((i) => {
        const category = isCategory(i.category) ? i.category : "personal";
        return { content: String(i.content).trim().slice(0, 4000), category, sensitivity: i.sensitivity === "sensitive" || SENSITIVE_CATEGORIES.includes(category as never) ? "sensitive" : "normal" };
      });
      if (clean.length) return { items: clean, parser: "llm" };
    } catch (e) {
      console.error("InvokeLLM failed, heuristic fallback", String(e));
    }
    return { items: heuristicItems(text), parser: "heuristic" };
  },
  async "import.commit"(c, a) {
    let items: Rec[];
    let instructions: Rec[] = [];
    if (a.passport !== undefined) {
      const p = a.passport as Rec;
      if (!p || typeof p !== "object" || p.format !== "memory-passport/v1" || !Array.isArray(p.memories)) throw bad("passport must be a memory-passport/v1 export");
      items = (p.memories as Rec[]).filter((m) => (m.status ?? "active") === "active");
      instructions = Array.isArray(p.instructions) ? p.instructions : [];
    } else {
      if (!Array.isArray(a.items)) throw bad("items[] or passport required");
      items = a.items as Rec[];
    }
    if (items.length > 200 || instructions.length > 200) throw bad("max 200 items per import");
    // validate everything up front
    const parsed = items.map((i, n) => {
      try {
        const category = validCategory(i?.category);
        return { content: validContent(i?.content), category, tags: validTags(i?.tags), sensitivity: validSensitivity(i?.sensitivity, category) };
      } catch (e) {
        throw bad(`items[${n}]: ${(e as Error).message}`);
      }
    });
    const settings = await c.store.first("PassportSettings");
    await assertMemoryQuota(c.store, settings, parsed.length);
    await ensureNamespaces(c, parsed.map((p) => p.category));
    const existing = await c.store.list("Memory", { status: "active" }, "-created_date", 5000);
    const seenKeys = new Set<string>();
    let imported = 0, deduplicated = 0;
    const errors: string[] = [];
    await runPool(parsed, 5, async (p) => {
      const key = `${p.category}|${normalizeContent(p.content)}`;
      if (seenKeys.has(key)) return void deduplicated++;
      seenKeys.add(key);
      try {
        const r = await createMemory(c.store, c.provider, settings, { ...p, source_app: "Import", source_agent_id: null }, { skipQuota: true, existing });
        r.deduplicated ? deduplicated++ : imported++;
      } catch (e) {
        errors.push((e as Error).message.slice(0, 200));
      }
    });
    let instructionsImported = 0;
    for (const i of instructions) {
      if (typeof i?.text !== "string" || !i.text.trim()) continue;
      await c.store.create("Instruction", { text: i.text.trim().slice(0, 1000), scope: SCOPES.includes(i.scope) ? i.scope : "global", active: i.active !== false });
      instructionsImported++;
    }
    await logActivity(c.store, { actor: USER_ACTOR, type: "import", summary: `You imported ${imported} memories${deduplicated ? ` (${deduplicated} duplicates skipped)` : ""}`, outcome: errors.length ? "failed" : "info", details: { imported, deduplicated, failed: errors.length } });
    return { imported, deduplicated, failed: errors.length, errors: errors.slice(0, 10), instructions_imported: instructionsImported };
  },

  // ---- instructions ----
  async "instructions.list"(c) {
    return { instructions: (await c.store.list("Instruction", {}, "created_date", 500)).map(strip) };
  },
  async "instructions.create"(c, a) {
    const text = str(a, "text", 1000, true)!;
    const scope = str(a, "scope", 20) ?? "global";
    if (!SCOPES.includes(scope)) throw bad(`scope must be one of ${SCOPES.join(", ")}`);
    const enforced_by = str(a, "enforced_by", 64);
    if (enforced_by && !ACTIONS[enforced_by]) throw bad("enforced_by must be an action_type");
    const i = await c.store.create("Instruction", { text, scope, active: a.active !== false, enforced_by: enforced_by ?? "" });
    return { instruction: strip(i) };
  },
  async "instructions.update"(c, a) {
    const cur = await mustGet(c, "Instruction", a.id);
    const patch: Record<string, unknown> = {};
    const text = str(a, "text", 1000);
    if (text) patch.text = text;
    const scope = str(a, "scope", 20);
    if (scope) {
      if (!SCOPES.includes(scope)) throw bad(`scope must be one of ${SCOPES.join(", ")}`);
      patch.scope = scope;
    }
    if (a.active !== undefined) {
      if (typeof a.active !== "boolean") throw bad("active must be boolean");
      patch.active = a.active;
    }
    return { instruction: strip(await c.store.update("Instruction", cur.id, patch, cur)) };
  },
  async "instructions.delete"(c, a) {
    const cur = await mustGet(c, "Instruction", a.id);
    await c.store.remove("Instruction", cur.id);
    return { deleted: true, id: cur.id };
  },

  // ---- agents ----
  async "agents.list"(c) {
    return { agents: (await c.store.list("Agent", {}, "-created_date", 100)).map(strip) };
  },
  async "agents.create"(c, a) {
    const name = str(a, "name", 60, true)!;
    const client_type = str(a, "client_type", 30) ?? "other";
    if (!CLIENT_TYPES.includes(client_type)) throw bad(`client_type must be one of ${CLIENT_TYPES.join(", ")}`);
    const presetName = str(a, "preset", 20) ?? "readonly";
    const preset = PRESETS[presetName];
    if (!preset) throw bad(`preset must be one of ${Object.keys(PRESETS).join(", ")}`);
    const settings = await ensureSettings(c.store, c.user.email);
    if ((settings.plan ?? "free") === "free" && (await c.store.count("Agent", { status: "active" })) >= FREE_LIMITS.agents) {
      throw new ApiError(403, "plan_limit", `The free plan allows ${FREE_LIMITS.agents} connected apps. Revoke one or upgrade to Passport Pro.`);
    }
    const token = generateToken();
    const agent = await c.store.create("Agent", {
      name, client_type, token_hash: await sha256Hex(token), token_prefix: token.slice(0, 12), status: "active",
      read_categories: preset.read, write_categories: preset.write, can_request_actions: preset.can_request_actions,
    });
    await logActivity(c.store, { agent_id: agent.id, actor: USER_ACTOR, type: "agent.create", summary: `You connected ${name} (${presetName} preset)`, outcome: "info" });
    return { agent: strip(agent), token };
  },
  async "agents.update"(c, a) {
    const cur = await mustGet(c, "Agent", a.id);
    const patch: Record<string, unknown> = {};
    if (a.read_categories !== undefined) patch.read_categories = catList(a.read_categories, "read_categories");
    if (a.write_categories !== undefined) patch.write_categories = catList(a.write_categories, "write_categories");
    if (a.can_request_actions !== undefined) {
      if (typeof a.can_request_actions !== "boolean") throw bad("can_request_actions must be boolean");
      patch.can_request_actions = a.can_request_actions;
    }
    const name = str(a, "name", 60);
    if (name) patch.name = name;
    const agent = await c.store.update("Agent", cur.id, patch, cur);
    await logActivity(c.store, { agent_id: cur.id, actor: USER_ACTOR, type: "agent.update", summary: `You changed permissions for ${agent.name}`, outcome: "info" });
    return { agent: strip(agent) };
  },
  async "agents.revoke"(c, a) {
    const cur = await mustGet(c, "Agent", a.id);
    const agent = await c.store.update("Agent", cur.id, { status: "revoked" }, cur);
    for (const g of await c.store.list("Grant", { agent_id: cur.id, status: "active" })) await c.store.update("Grant", g.id, { status: "revoked" }, g);
    await cancelPending(c, cur.id);
    await logActivity(c.store, { agent_id: cur.id, actor: USER_ACTOR, type: "agent.revoke", summary: `You revoked ${cur.name}`, outcome: "info" });
    return { agent: strip(agent) };
  },
  async "agents.delete"(c, a) {
    const cur = await mustGet(c, "Agent", a.id);
    await cancelPending(c, cur.id);
    for (const g of await c.store.list("Grant", { agent_id: cur.id })) await c.store.remove("Grant", g.id);
    for (const p of await c.store.list("ActionPolicy", { agent_id: cur.id })) await c.store.remove("ActionPolicy", p.id);
    await c.store.remove("Agent", cur.id);
    await logActivity(c.store, { agent_id: cur.id, actor: USER_ACTOR, type: "agent.delete", summary: `You deleted ${cur.name}`, outcome: "info" });
    return { deleted: true, id: cur.id };
  },

  // ---- grants / policies ----
  async "grants.list"(c) {
    const [grants, agents] = await Promise.all([c.store.list("Grant", { status: "active" }), c.store.list("Agent")]);
    return {
      grants: grants.filter((g) => isGrantLive(g as never, Date.now()))
        .map((g) => ({ ...strip(g), agent_name: agents.find((x) => x.id === g.agent_id)?.name ?? "(deleted app)" })),
    };
  },
  async "grants.revoke"(c, a) {
    const g = await mustGet(c, "Grant", a.id);
    await c.store.update("Grant", g.id, { status: "revoked" }, g);
    await logActivity(c.store, { agent_id: g.agent_id, actor: USER_ACTOR, type: "grant.revoke", summary: `You revoked temporary ${g.access} access to ${catLabel(g.category)}`, outcome: "info" });
    return { revoked: true, id: g.id };
  },
  async "policies.list"(c) {
    return {
      policies: (await c.store.list("ActionPolicy")).map(strip),
      actions: Object.entries(ACTIONS).map(([t, d]) => ({ action_type: t, description: d.description, params: d.params_schema, sandbox: d.sandbox })),
    };
  },
  async "policies.set"(c, a) {
    const agentId = str(a, "agent_id", 100, true)!;
    const type = str(a, "action_type", 64, true)!;
    if (!ACTIONS[type]) throw bad("unknown action_type");
    if (!(POLICIES as unknown[]).includes(a.policy)) throw bad("policy must be ALLOW, ASK or DENY");
    if (agentId !== "*") await mustGet(c, "Agent", agentId);
    const p = await setPolicy(c.store, agentId, type, a.policy as string);
    await logActivity(c.store, { agent_id: agentId === "*" ? "" : agentId, actor: USER_ACTOR, type: "policy.set", summary: `You set ${type} to ${a.policy}${agentId === "*" ? " globally" : ""}`, outcome: "info" });
    return { policy: strip(p) };
  },

  // ---- approvals ----
  async "approvals.list"(c, a) {
    const status = str(a, "status", 20);
    let rows = await expireStale(c, await c.store.list("ApprovalRequest", {}, "-created_date", 200));
    if (status) rows = rows.filter((r) => r.status === status);
    return { approvals: rows.map(approvalView) };
  },
  async "approvals.decide"(c, a) {
    const ap = await mustGet(c, "ApprovalRequest", a.id);
    if (a.decision !== "approve" && a.decision !== "deny") throw bad("decision must be approve or deny");
    const mode = a.mode ?? "once";
    if (mode !== "once" && mode !== "persistent") throw bad("mode must be once or persistent");
    if (ap.status !== "pending") throw new ApiError(409, "not_pending", `Request is already ${ap.status}`);
    const now = new Date().toISOString();
    if (ap.expires_at && Date.parse(ap.expires_at) < Date.now()) {
      await c.store.claim("ApprovalRequest", ap.id, { status: "pending" }, { status: "expired" });
      throw new ApiError(409, "expired", "Request expired");
    }
    const label = ap.kind === "action" ? ap.action_type : ap.kind === "memory_access" ? `${ap.params?.access} access to ${catLabel(ap.params?.category)}` : "permission change";
    if (a.decision === "deny") {
      if (!await c.store.claim("ApprovalRequest", ap.id, { status: "pending" }, { status: "denied", decided_at: now })) throw new ApiError(409, "not_pending", "Request was already decided");
      await logActivity(c.store, { agent_id: ap.agent_id, actor: USER_ACTOR, type: "approval.deny", summary: `You denied ${ap.agent_name}'s ${label}`, outcome: "denied", details: { approval_id: ap.id } });
      return { approval: approvalView({ ...ap, status: "denied", decided_at: now }) };
    }
    // single-use transition pending → approved (conditional write); losers get 409
    if (!await c.store.claim("ApprovalRequest", ap.id, { status: "pending" }, { status: "approved", decided_at: now, decision_mode: mode })) {
      throw new ApiError(409, "not_pending", "Request was already decided");
    }
    const approved = { ...ap, status: "approved", decided_at: now, decision_mode: mode };
    await logActivity(c.store, { agent_id: ap.agent_id, actor: USER_ACTOR, type: "approval.approve", summary: `You approved ${ap.agent_name}'s ${label}${ap.kind !== "action" ? ` (${mode})` : ""}`, outcome: "allowed", details: { approval_id: ap.id } });
    if (ap.kind === "action") {
      return { approval: approvalView(await executeApprovedAction(c.store, ap.id)) };
    }
    const agent = await c.store.get("Agent", ap.agent_id);
    const failWith = async (error: string) => {
      await c.store.update("ApprovalRequest", ap.id, { status: "failed", error });
      return { approval: approvalView({ ...approved, status: "failed", error }) };
    };
    if (!agent || agent.status !== "active") return failWith("agent is revoked or deleted");
    if (ap.kind === "memory_access") {
      const { category, access, duration_minutes } = ap.params ?? {};
      if (!isCategory(category) || (access !== "read" && access !== "write")) return failWith("invalid stored request");
      const locked: string[] = (await c.store.first("PassportSettings"))?.locked_categories ?? [];
      if (locked.includes(category)) return failWith(`${catLabel(category)} is locked`);
      if (mode === "persistent") {
        const key = access === "read" ? "read_categories" : "write_categories";
        await c.store.update("Agent", agent.id, { [key]: [...new Set([...(agent[key] ?? []), category])] }, agent);
        return { approval: approvalView(approved) };
      }
      const minutes = Number.isInteger(duration_minutes) && duration_minutes > 0 && duration_minutes <= 1440 ? duration_minutes : 15;
      const g = await c.store.create("Grant", { agent_id: agent.id, category, access, status: "active", approval_id: ap.id, expires_at: new Date(Date.now() + minutes * 60000).toISOString() });
      return { approval: approvalView(approved), grant: strip(g) };
    }
    if (ap.kind === "permission_change") {
      const changes = (ap.params?.changes ?? []) as ResolvedChange[];
      const summary = await applyChanges(c.store, changes, ap.id);
      return { approval: approvalView(approved), applied_changes: summary };
    }
    return failWith("unknown request kind");
  },

  // ---- activity / tasks ----
  async "activity.list"(c, a) {
    const limit = typeof a.limit === "number" && Number.isInteger(a.limit) ? Math.min(Math.max(a.limit, 1), 500) : 50;
    const agentId = str(a, "agent_id", 100);
    return { activity: (await c.store.list("Activity", agentId ? { agent_id: agentId } : {}, "-created_date", limit)).map(strip) };
  },
  async "tasks.list"(c) {
    return { tasks: (await c.store.list("Task", {}, "-updated_date", 200)).map(strip) };
  },
  async "tasks.delete"(c, a) {
    const t = await mustGet(c, "Task", a.id);
    await c.store.remove("Task", t.id);
    return { deleted: true, id: t.id };
  },

  // ---- settings / plan / account ----
  async "settings.update"(c, a) {
    const cur = await ensureSettings(c.store, c.user.email);
    const patch: Record<string, unknown> = {};
    if (a.global_pause !== undefined) {
      if (typeof a.global_pause !== "boolean") throw bad("global_pause must be boolean");
      patch.global_pause = a.global_pause;
    }
    if (a.locked_categories !== undefined) patch.locked_categories = catList(a.locked_categories, "locked_categories");
    if (a.email_recipients !== undefined) {
      const v = a.email_recipients;
      if (!Array.isArray(v) || v.length > 10 || v.some((e) => typeof e !== "string" || !EMAIL_RE.test(e.trim()))) throw bad("email_recipients must be ≤10 email addresses");
      patch.email_recipients = [...new Set((v as string[]).map((e) => e.trim().toLowerCase()))];
    }
    const dn = str(a, "display_name", 80);
    if (dn !== undefined) patch.display_name = dn;
    if (a.onboarding_step !== undefined) {
      if (typeof a.onboarding_step !== "number" || !Number.isInteger(a.onboarding_step) || a.onboarding_step < 0 || a.onboarding_step > 100) throw bad("onboarding_step must be an integer");
      patch.onboarding_step = a.onboarding_step;
    }
    const s = await c.store.update("PassportSettings", cur.id, patch, cur);
    if (patch.global_pause !== undefined) {
      await logActivity(c.store, { actor: USER_ACTOR, type: "settings.pause", summary: patch.global_pause ? "You paused all agent access" : "You resumed agent access", outcome: "info" });
    }
    if (patch.locked_categories !== undefined) {
      await logActivity(c.store, { actor: USER_ACTOR, type: "settings.lock", summary: `Locked categories: ${(patch.locked_categories as string[]).map(catLabel).join(", ") || "none"}`, outcome: "info" });
    }
    return { settings: strip(s) };
  },
  async "upgrade.intent"(c, a) {
    if (a.plan !== "pro_monthly" && a.plan !== "pro_yearly") throw bad("plan must be pro_monthly or pro_yearly");
    const intent = await c.store.create("UpgradeIntent", { email: c.user.email, plan: a.plan, note: str(a, "note", 500) ?? "" });
    return { intent: strip(intent), message: "Thanks! Payments are not live yet; we recorded your interest in Passport Pro. Your plan has not changed." };
  },
  async "account.delete_data"(c, a) {
    if (a.confirm !== "DELETE") throw bad("confirm must be 'DELETE'");
    const namespaces = await c.store.list("Namespace");
    const providerErrors: string[] = [];
    for (const ns of namespaces) {
      await c.provider.deleteNamespace(ns.provider_namespace).catch((e) => {
        if (!String(e).includes("404")) providerErrors.push(String((e as Error).message ?? e).slice(0, 120));
      });
    }
    if (providerErrors.length) {
      throw new ApiError(502, "provider_error", `Could not delete ${providerErrors.length} provider namespace(s); nothing else was deleted. Try again.`);
    }
    const deleted: Record<string, number> = {};
    for (const e of ALL_ENTITIES) deleted[e] = await c.store.removeAll(e);
    return { deleted, provider_namespaces_deleted: namespaces.length };
  },

  async "demo.seed"(c) {
    const settings = await ensureSettings(c.store, c.user.email);
    if (!settings.display_name) await c.store.update("PassportSettings", settings.id, { display_name: "Alex Rivera (synthetic demo)" }, settings);
    const items: [string, string, string[]][] = [
      ["Name: Alex Rivera (synthetic demo persona). Lives in Toronto.", "personal", ["demo"]],
      ["Prefers concise answers with code examples first.", "preferences", ["style"]],
      ["Prefers prices in CAD.", "preferences", ["currency"]],
      ["Uses TypeScript for new projects; prefers pnpm and Vitest.", "preferences", ["coding"]],
      ["Building 'Trailmate', a hiking-route planner (React Native + Supabase).", "projects", ["trailmate"]],
      ["Trailmate decision: offline maps via MapLibre; launch beta in March.", "projects", ["trailmate"]],
      ["Senior frontend engineer at a fintech startup; 6 years experience.", "work", ["career"]],
      ["BSc Computer Science, University of Waterloo (synthetic).", "education", []],
      ["Laptop budget: $1,200", "financial", ["shopping"]],
      ["Mild peanut allergy (synthetic demo data).", "health", []],
    ];
    await ensureNamespaces(c, items.map((i) => i[1]));
    const existing = await c.store.list("Memory", { status: "active" }, "-created_date", 5000);
    const fresh = items.filter(([content, category]) => !existing.some((m) => m.category === category && normalizeContent(String(m.content)) === normalizeContent(content)));
    await assertMemoryQuota(c.store, settings, fresh.length);
    let created = 0;
    const mems = await runPool(items, 5, async ([content, category, tags]) => {
      const r = await createMemory(c.store, c.provider, settings, { content, category, tags, source_app: "Demo seed", source_agent_id: null }, { skipQuota: true, existing });
      if (!r.deduplicated) created++;
      return r.memory;
    });
    const agents = await c.store.list("Agent", { status: "active" });
    const budget = mems.find((m) => m.content === "Laptop budget: $1,200");
    if (budget && agents.length) await c.store.update("Memory", budget.id, { shared_agent_ids: agents.map((a) => a.id) }, budget);
    const existingIns = await c.store.list("Instruction");
    const ins: [string, string, string][] = [
      ["Prefer CAD for all prices.", "global", ""],
      ["Be concise.", "global", ""],
      ["Use TypeScript for code examples.", "coding", ""],
      ["Never contact anyone without asking me first.", "global", "email.send"],
    ];
    for (const [text, scope, enforced_by] of ins) {
      if (!existingIns.some((i) => i.text === text)) await c.store.create("Instruction", { text, scope, active: true, enforced_by });
    }
    if (!(await c.store.list("Task")).some((t) => t.title === "Plan Lisbon trip")) {
      await c.store.create("Task", {
        title: "Plan Lisbon trip", objective: "4-night trip to Lisbon in May, total stay budget under $900 CAD.", status: "active",
        decisions: ["Stay in Alfama or Baixa", "Travel dates May 12–16"],
        completed_steps: ["Compared flights", "Shortlisted 3 apartments"],
        next_steps: ["Pick an apartment", "Request booking approval (sandbox)", "Email itinerary to Alex"],
        contributors: ["Demo seed"], memory_refs: [], last_agent: "Demo seed",
        handoff_note: "Shortlist is ready; next agent should compare the 3 listings and request a sandbox booking.",
      });
    }
    await logActivity(c.store, { actor: USER_ACTOR, type: "demo.seed", summary: `Loaded synthetic demo data (${created} new memories)`, outcome: "info" });
    return { seeded: true, memories_created: created, persona: "Alex Rivera (synthetic)" };
  },

  async "connector.info"() {
    return {
      base_url: BASE_URL,
      gateway_url: `${BASE_URL}/functions/agentApi`,
      connector_url: `${BASE_URL}/connector/memory-passport-mcp.mjs`,
    };
  },
};

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return Response.json({ ok: false, error: { code: "method_not_allowed", message: "Use POST" } }, { status: 405 });
  const base44 = createClientFromRequest(req);
  let user: { id: string; email: string; full_name?: string } | null = null;
  try {
    user = await base44.auth.me();
  } catch {
    user = null;
  }
  if (!user?.id) return Response.json({ ok: false, error: { code: "unauthorized", message: "Sign in required" } }, { status: 401 });
  let body: { op?: unknown; args?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: { code: "bad_json", message: "Body must be JSON {op, args}" } });
  }
  const op = typeof body?.op === "string" ? body.op : "";
  const fn = Object.hasOwn(OPS, op) ? OPS[op] : undefined;
  if (!fn) return Response.json({ ok: false, error: { code: "unknown_op", message: `Unknown op "${op.slice(0, 40)}"` } });
  const args: Args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? body.args as Args : {};
  // Reads use the signed-in user's own client (own rate allowance; RLS read = own owner_id); writes use the service role.
  const store = new Store(base44, user.id, { userScopedReads: true });
  const ctx: Ctx = { store, user, base44, provider: new BackboardProvider(store, (await secrets.get("BACKBOARD_API_KEY")) ?? "") };
  try {
    // fresh settings read; its rev_<Entity> fields validate the isolate cache for the rest of this request
    store.useRevs(await store.first("PassportSettings"));
    return Response.json({ ok: true, data: await fn(ctx, args) });
  } catch (e) {
    if (e instanceof ApiError) return Response.json({ ok: false, error: { code: e.code, message: e.message } });
    const msg = String((e as Error)?.message ?? e);
    if (/rate limit/i.test(msg)) {
      console.error("app rate limited", op, msg.slice(0, 300));
      return Response.json({ ok: false, error: { code: "rate_limited", message: "Too many requests; retry in a few seconds" } });
    }
    console.error("app op failed", op, String((e as Error)?.stack ?? e));
    return Response.json({ ok: false, error: { code: "internal", message: "Something went wrong" } });
  } finally {
    await store.flush();
  }
}
