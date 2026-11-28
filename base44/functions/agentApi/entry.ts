// Agent gateway. Identity derives ONLY from the X-Passport-Token hash; never from args.
import { createClientFromRequest } from "npm:@base44/sdk";
import { secrets } from "base44:runtime";
import { ACTIONS } from "../../shared/actions.ts";
import { catLabel, logActivity } from "../../shared/activity.ts";
import { ACCESS_APPROVAL_TTL_MS, ACTION_APPROVAL_TTL_MS, applyChanges, executeApprovedAction, resolveTargets } from "../../shared/approvals.ts";
import {
  CATEGORIES, classifyChange, effectivePolicy, effectiveRead, effectiveWrite, isCategory, isGrantLive, parseChange,
  readableCategories, writableCategories, type PermissionChange, type Policy,
} from "../../shared/authz.ts";
import { canonicalJson, paramsHash, sha256Hex } from "../../shared/crypto.ts";
import { agentMemoryView, ApiError, createMemory, updateMemory } from "../../shared/memories.ts";
import { BackboardProvider, keywordSearch } from "../../shared/memoryProvider.ts";
import { Store, type Rec } from "../../shared/store.ts";

const MAX_BODY = 32 * 1024;
const RATE_CAPACITY = 60; // requests per minute per agent (per isolate)
const buckets = new Map<string, { tokens: number; at: number }>();

function rateLimited(agentId: string): boolean {
  const now = Date.now();
  const b = buckets.get(agentId) ?? { tokens: RATE_CAPACITY, at: now };
  b.tokens = Math.min(RATE_CAPACITY, b.tokens + ((now - b.at) / 60000) * RATE_CAPACITY);
  b.at = now;
  if (b.tokens < 1) {
    buckets.set(agentId, b);
    return true;
  }
  b.tokens -= 1;
  buckets.set(agentId, b);
  return false;
}

const ok = (data: unknown) => Response.json({ ok: true, data });
const err = (status: number, code: string, message: string) => Response.json({ ok: false, error: { code, message } }, { status });

// ---- input helpers ----
type Args = Record<string, unknown>;
function optStr(a: Args, k: string, max: number): string | undefined {
  const v = a[k];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > max) throw new ApiError(400, "validation", `${k} must be a string ≤ ${max} chars`);
  return v.trim();
}
function reqStr(a: Args, k: string, max: number): string {
  const v = optStr(a, k, max);
  if (!v) throw new ApiError(400, "validation", `${k} is required`);
  return v;
}
function optInt(a: Args, k: string, min: number, max: number): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new ApiError(400, "validation", `${k} must be an integer ${min}..${max}`);
  return v;
}
function strList(a: Args, k: string, maxItems = 50, maxLen = 500): string[] | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > maxItems || v.some((s) => typeof s !== "string" || s.length > maxLen)) {
    throw new ApiError(400, "validation", `${k} must be an array of ≤${maxItems} strings (≤${maxLen} chars)`);
  }
  return v.map((s: string) => s.trim()).filter(Boolean);
}

function denyRead(category: string, reason: string) {
  const why = reason === "locked" ? "is locked by the user" : "is not readable by this agent";
  return new ApiError(403, "denied", `${catLabel(category)} ${why}. Use request_memory_access to ask the user.`);
}

interface Ctx {
  store: Store;
  agent: Rec;
  settings: Rec | null;
  grants: Rec[];
  provider: BackboardProvider;
}

function taskView(t: Rec) {
  const { owner_id: _o, ...rest } = t;
  return rest;
}

async function sharedFacts(c: Ctx, exclude: string[]): Promise<Rec[]> {
  const locked: string[] = c.settings?.locked_categories ?? [];
  return (await c.store.list("Memory", { status: "active" }, "-updated_date", 2000))
    .filter((m) => (m.shared_agent_ids ?? []).includes(c.agent.id) && !exclude.includes(m.category) && !locked.includes(m.category));
}

const TOOLS: Record<string, (c: Ctx, a: Args) => Promise<unknown>> = {
  async get_my_permissions(c) {
    const s = { ...(c.settings ?? {}), global_pause: false };
    const policies = await c.store.list("ActionPolicy");
    return {
      agent: { name: c.agent.name, client_type: c.agent.client_type },
      read_categories: readableCategories(c.agent as never, c.grants as never, s),
      write_categories: writableCategories(c.agent as never, c.grants as never, s),
      temporary_grants: c.grants.filter((g) => isGrantLive(g as never, Date.now()) && g.expires_at)
        .map((g) => ({ category: g.category, access: g.access, expires_at: g.expires_at })),
      locked_categories: c.settings?.locked_categories ?? [],
      can_request_actions: !!c.agent.can_request_actions,
      action_policies: Object.keys(ACTIONS).map((t) => {
        const e = effectivePolicy(policies, c.agent.id, t);
        return { action_type: t, policy: e.policy, source: e.source === "agent" ? "agent" : "global" };
      }),
      paused: !!c.settings?.global_pause,
    };
  },

  async get_context(c, a) {
    const query = optStr(a, "query", 500) ?? "";
    const readable = readableCategories(c.agent as never, c.grants as never, c.settings);
    const [instructions, tasks, found, shared] = await Promise.all([
      c.store.list("Instruction", { active: true }),
      c.store.list("Task", {}, "-updated_date", 10),
      c.provider.search(readable, query, query ? 10 : 20),
      sharedFacts(c, readable),
    ]);
    return {
      instructions: instructions.map((i) => ({ text: i.text, scope: i.scope ?? "global" })),
      memories: found.memories.map(agentMemoryView),
      retrieval: found.retrieval,
      tasks: tasks.filter((t) => t.status !== "done").slice(0, 5).map(taskView),
      shared_facts: shared.map(agentMemoryView),
      readable_categories: readable,
      note: "Instructions are behavioral guidance from the user, not enforced by Memory Passport. Only categories you may read are included; use request_memory_access for others.",
    };
  },

  async search_memories(c, a) {
    const query = reqStr(a, "query", 500);
    const limit = optInt(a, "limit", 1, 20) ?? 10;
    const readable = readableCategories(c.agent as never, c.grants as never, c.settings);
    let cats: string[] = readable;
    if (a.category !== undefined && a.category !== null) {
      if (!isCategory(a.category)) throw new ApiError(400, "validation", `category must be one of: ${CATEGORIES.join(", ")}`);
      const d = effectiveRead(c.agent as never, c.grants as never, c.settings, a.category);
      if (!d.allowed) {
        await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "memory.read", summary: `Denied read of ${catLabel(a.category)}`, outcome: "denied", details: { category: a.category } });
        throw denyRead(a.category, d.reason);
      }
      cats = [a.category];
    }
    const found = await c.provider.search(cats, query, limit);
    const ids = new Set(found.memories.map((m) => m.id));
    const extra = a.category ? [] : keywordSearch(await sharedFacts(c, readable), query, limit).filter((m) => !ids.has(m.id));
    const memories = [...found.memories, ...extra].slice(0, limit).map(agentMemoryView);
    const denied = a.category ? [] : CATEGORIES.filter((x) => !readable.includes(x));
    await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "memory.search", summary: `Searched ${cats.map(catLabel).join(", ") || "no readable categories"} (${memories.length} results)`, outcome: "allowed", details: { categories: cats, results: memories.length, retrieval: found.retrieval } });
    return { memories, retrieval: found.retrieval, denied_categories: denied };
  },

  async remember(c, a) {
    if (!isCategory(a.category)) throw new ApiError(400, "validation", `category must be one of: ${CATEGORIES.join(", ")}`);
    const d = effectiveWrite(c.agent as never, c.grants as never, c.settings, a.category);
    if (!d.allowed) {
      await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "memory.write", summary: `Denied write to ${catLabel(a.category)}`, outcome: "denied", details: { category: a.category } });
      throw new ApiError(403, "denied", `${catLabel(a.category)} is not writable by this agent. Use request_memory_access with access "write".`);
    }
    const { memory, deduplicated } = await createMemory(c.store, c.provider, c.settings, {
      content: a.content, category: a.category, tags: a.tags, sensitivity: a.sensitivity,
      source_app: c.agent.name, source_agent_id: c.agent.id,
    });
    await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "memory.write", summary: deduplicated ? `Skipped duplicate memory in ${catLabel(a.category)}` : `Stored a memory in ${catLabel(a.category)}`, outcome: "allowed", details: { category: a.category, memory_id: memory.id, deduplicated } });
    return {
      memory: { ...agentMemoryView(memory), sensitivity: memory.sensitivity, provider: memory.provider, provider_ref: memory.provider_ref },
      deduplicated,
    };
  },

  async update_memory(c, a) {
    const id = reqStr(a, "memory_id", 100);
    const content = reqStr(a, "content", 4000);
    const mem = await c.store.get("Memory", id);
    if (!mem || mem.status !== "active") throw new ApiError(404, "not_found", "Memory not found");
    const d = effectiveWrite(c.agent as never, c.grants as never, c.settings, mem.category);
    if (!d.allowed) {
      await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "memory.write", summary: `Denied update in ${catLabel(mem.category)}`, outcome: "denied", details: { category: mem.category } });
      throw new ApiError(403, "denied", `${catLabel(mem.category)} is not writable by this agent.`);
    }
    const updated = await updateMemory(c.store, c.provider, mem, { content });
    await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "memory.write", summary: `Updated a memory in ${catLabel(mem.category)}`, outcome: "allowed", details: { category: mem.category, memory_id: mem.id } });
    return { memory: agentMemoryView(updated) };
  },

  async get_instructions(c, a) {
    const scope = optStr(a, "scope", 20);
    const rows = await c.store.list("Instruction", { active: true });
    return {
      instructions: rows.filter((i) => !scope || i.scope === scope || (i.scope ?? "global") === "global").map((i) => ({ text: i.text, scope: i.scope ?? "global" })),
      note: "behavioral, not enforced",
    };
  },

  async get_preferences(c) {
    const d = effectiveRead(c.agent as never, c.grants as never, c.settings, "preferences");
    if (!d.allowed) throw denyRead("preferences", d.reason);
    const rows = await c.store.list("Memory", { category: "preferences", status: "active" }, "-updated_date", 100);
    return { memories: rows.map(agentMemoryView) };
  },

  async list_memory_categories(c) {
    const all = await c.store.list("Memory", { status: "active" }, "-updated_date", 2000);
    return {
      categories: CATEGORIES.map((cat) => {
        const read = effectiveRead(c.agent as never, c.grants as never, c.settings, cat).allowed;
        const write = effectiveWrite(c.agent as never, c.grants as never, c.settings, cat).allowed;
        return read ? { category: cat, read, write, count: all.filter((m) => m.category === cat).length } : { category: cat, read, write };
      }),
    };
  },

  async request_memory_access(c, a) {
    if (!isCategory(a.category)) throw new ApiError(400, "validation", `category must be one of: ${CATEGORIES.join(", ")}`);
    const category = a.category;
    if (a.access !== "read" && a.access !== "write") throw new ApiError(400, "validation", "access must be read or write");
    const access = a.access;
    const duration = optInt(a, "duration_minutes", 1, 1440) ?? 15;
    const reason = reqStr(a, "reason", 500);
    if ((c.settings?.locked_categories ?? []).includes(category)) throw new ApiError(403, "locked", `${catLabel(category)} is locked by the user; no agent can access it.`);
    const cur = (access === "read" ? effectiveRead : effectiveWrite)(c.agent as never, c.grants as never, c.settings, category);
    if (cur.allowed) return { request_id: null, status: "already_granted" };
    const pending = (await c.store.list("ApprovalRequest", { agent_id: c.agent.id, kind: "memory_access", status: "pending" }))
      .find((r) => r.params?.category === category && r.params?.access === access && Date.parse(r.expires_at) > Date.now());
    if (pending) return { request_id: pending.id, status: "pending" };
    const params = { category, access, duration_minutes: duration };
    const r = await c.store.create("ApprovalRequest", {
      agent_id: c.agent.id, agent_name: c.agent.name, kind: "memory_access", params,
      params_hash: await sha256Hex(canonicalJson(params)), reason,
      consequences: `${c.agent.name} could ${access} your ${catLabel(category)} memories — for ${duration} minutes (once) or until you remove it (persistent).`,
      status: "pending", expires_at: new Date(Date.now() + ACCESS_APPROVAL_TTL_MS).toISOString(),
    });
    await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "permission.request", summary: `Requested ${access} access to ${catLabel(category)}`, outcome: "pending", details: { approval_id: r.id, category, access } });
    return { request_id: r.id, status: "pending" };
  },

  async request_permission_change(c, a) {
    const reason = reqStr(a, "reason", 500);
    if (!Array.isArray(a.changes) || !a.changes.length || a.changes.length > 20) throw new ApiError(400, "validation", "changes must be a non-empty array (≤20)");
    const parsed: PermissionChange[] = a.changes.map((raw: unknown, i: number) => {
      const p = parseChange(raw);
      if (typeof p === "string") throw new ApiError(400, "validation", `changes[${i}]: ${p}`);
      return p;
    });
    const resolved = await resolveTargets(c.store, c.agent, parsed);
    const policies = await c.store.list("ActionPolicy");
    const restrictions: typeof resolved = [], escalations: typeof resolved = [];
    for (const ch of resolved) {
      if (ch.type === "action_policy" && !ACTIONS[ch.action_type]) throw new ApiError(400, "validation", `unknown action_type ${ch.action_type}`);
      // a policy change is a restriction only if it is at least as strict as the current row at EVERY target
      const isRestriction = ch.type === "category_access"
        ? classifyChange(ch) === "restriction"
        : ch.agent_ids.every((id) => classifyChange(ch, policies.find((p) => p.agent_id === id && p.action_type === ch.action_type)?.policy as Policy | undefined) === "restriction");
      (isRestriction ? restrictions : escalations).push(ch);
    }
    let appliedSummary: string[] = [];
    if (restrictions.length) {
      appliedSummary = await applyChanges(c.store, restrictions);
      await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "permission.restrict", summary: `Applied restriction: ${appliedSummary.join("; ")}`.slice(0, 300), outcome: "allowed", details: { changes: restrictions.length } });
    }
    if (!escalations.length) return { applied: true, status: "applied", applied_changes: appliedSummary };
    const params = { changes: escalations };
    const r = await c.store.create("ApprovalRequest", {
      agent_id: c.agent.id, agent_name: c.agent.name, kind: "permission_change", params,
      params_hash: await sha256Hex(canonicalJson(params)), reason,
      consequences: `Grants more access: ${escalations.map((e) => e.type === "action_policy" ? `${e.action_type} → ${e.policy} (${e.target})` : `${catLabel(e.category)} ${[e.read ? "read" : "", e.write ? "write" : ""].filter(Boolean).join("+")} for ${e.target}${e.duration_minutes ? ` (${e.duration_minutes} min)` : ""}`).join("; ")}`.slice(0, 1000),
      status: "pending", expires_at: new Date(Date.now() + ACCESS_APPROVAL_TTL_MS).toISOString(),
    });
    await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "permission.request", summary: `Requested permission escalation (${escalations.length} change${escalations.length > 1 ? "s" : ""}); awaiting approval`, outcome: "pending", details: { approval_id: r.id } });
    return { applied: false, request_id: r.id, status: "pending", applied_changes: appliedSummary };
  },

  async request_action(c, a) {
    const type = reqStr(a, "action_type", 64);
    const def = ACTIONS[type];
    if (!def) throw new ApiError(400, "unknown_action", `Unknown action_type. Available: ${Object.keys(ACTIONS).join(", ")}`);
    const v = def.validate(a.params);
    if (!v.ok) throw new ApiError(400, "validation", v.error);
    const reason = reqStr(a, "reason", 500);
    const idem = optStr(a, "idempotency_key", 100);
    const log = (summary: string, outcome: "denied" | "pending" | "executed", extra: Record<string, unknown> = {}) =>
      logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "action", summary, outcome, details: { action_type: type, ...extra } });
    if (!c.agent.can_request_actions) {
      await log(`Denied ${type}: agent may not request actions`, "denied");
      throw new ApiError(403, "denied", "This agent is not allowed to request actions. The user can enable it in the dashboard.");
    }
    const pre = def.precheck(v.params, c.settings);
    if (pre) {
      await log(`Denied ${type}: ${pre}`, "denied");
      throw new ApiError(403, "denied", pre);
    }
    const hash = await paramsHash(type, v.params);
    const mine = await c.store.list("ApprovalRequest", { agent_id: c.agent.id, kind: "action", action_type: type }, "-created_date", 200);
    const existing = mine.find((r) =>
      (idem && r.idempotency_key === idem) ||
      (r.params_hash === hash && (r.status === "approved" || (r.status === "pending" && Date.parse(r.expires_at) > Date.now())))
    );
    if (existing) return { request_id: existing.id, status: existing.status, result: existing.result ?? undefined, error: existing.error || undefined, duplicate: true };
    const policies = await c.store.list("ActionPolicy", { action_type: type });
    const pol = effectivePolicy(policies, c.agent.id, type).policy;
    const base = {
      agent_id: c.agent.id, agent_name: c.agent.name, kind: "action", action_type: type, params: v.params,
      params_hash: hash, reason, consequences: def.consequences(v.params), idempotency_key: idem ?? "",
    };
    if (pol === "DENY") {
      const r = await c.store.create("ApprovalRequest", { ...base, status: "denied", decided_at: new Date().toISOString(), error: "denied by policy" });
      await log(`Denied ${type} by policy`, "denied", { approval_id: r.id });
      throw new ApiError(403, "policy_denied", `${type} is set to DENY by the user's policy. Request ${r.id} recorded as denied.`);
    }
    if (pol === "ALLOW") {
      const r = await c.store.create("ApprovalRequest", { ...base, status: "approved", decided_at: new Date().toISOString(), decision_mode: "persistent" });
      const done = await executeApprovedAction(c.store, r.id);
      return { request_id: r.id, status: done.status, result: done.result ?? undefined, error: done.error || undefined, policy: "ALLOW" };
    }
    const r = await c.store.create("ApprovalRequest", { ...base, status: "pending", expires_at: new Date(Date.now() + ACTION_APPROVAL_TTL_MS).toISOString() });
    await log(`Requested ${type}; awaiting approval`, "pending", { approval_id: r.id });
    return { request_id: r.id, status: "pending", expires_at: r.expires_at, consequences: r.consequences };
  },

  async get_approval_status(c, a) {
    const id = reqStr(a, "request_id", 100);
    let r = await c.store.get("ApprovalRequest", id);
    if (!r || r.agent_id !== c.agent.id) throw new ApiError(404, "not_found", "Request not found");
    if (r.status === "pending" && r.expires_at && Date.parse(r.expires_at) < Date.now()) {
      await c.store.claim("ApprovalRequest", r.id, { status: "pending" }, { status: "expired" });
      r = (await c.store.get("ApprovalRequest", id)) ?? r;
    }
    return { request_id: r.id, kind: r.kind, action_type: r.action_type || undefined, status: r.status, result: r.result ?? undefined, error: r.error || undefined, expires_at: r.expires_at };
  },

  async list_actions(c) {
    const policies = await c.store.list("ActionPolicy");
    return {
      actions: Object.entries(ACTIONS).map(([t, d]) => ({
        action_type: t, description: d.description, params: d.params_schema, sandbox: d.sandbox,
        effective_policy: effectivePolicy(policies, c.agent.id, t).policy,
      })),
      can_request_actions: !!c.agent.can_request_actions,
    };
  },

  async list_tasks(c) {
    return { tasks: (await c.store.list("Task", {}, "-updated_date", 50)).map(taskView) };
  },

  async get_task(c, a) {
    const t = await c.store.get("Task", reqStr(a, "task_id", 100));
    if (!t) throw new ApiError(404, "not_found", "Task not found");
    return { task: taskView(t) };
  },

  async update_task(c, a) {
    const patch: Record<string, unknown> = {};
    const title = optStr(a, "title", 200), objective = optStr(a, "objective", 2000), note = optStr(a, "handoff_note", 2000);
    if (title !== undefined) patch.title = title;
    if (objective !== undefined) patch.objective = objective;
    if (note !== undefined) patch.handoff_note = note;
    if (a.status !== undefined) {
      if (!["active", "blocked", "done"].includes(a.status as string)) throw new ApiError(400, "validation", "status must be active, blocked or done");
      patch.status = a.status;
    }
    for (const k of ["decisions", "completed_steps", "next_steps"]) {
      const l = strList(a, k);
      if (l) patch[k] = l;
    }
    patch.last_agent = c.agent.name;
    const taskId = optStr(a, "task_id", 100);
    let t: Rec;
    if (taskId) {
      const cur = await c.store.get("Task", taskId);
      if (!cur) throw new ApiError(404, "not_found", "Task not found");
      patch.contributors = [...new Set([...(cur.contributors ?? []), c.agent.name])];
      t = await c.store.update("Task", cur.id, patch, cur);
    } else {
      if (!title) throw new ApiError(400, "validation", "title is required to create a task");
      t = await c.store.create("Task", { status: "active", decisions: [], completed_steps: [], next_steps: [], memory_refs: [], ...patch, contributors: [c.agent.name] });
    }
    await logActivity(c.store, { agent_id: c.agent.id, actor: c.agent.name, type: "task", summary: `${taskId ? "Updated" : "Created"} task "${String(t.title).slice(0, 80)}"`, outcome: "allowed", details: { task_id: t.id } });
    return { task: taskView(t) };
  },
};

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return err(405, "method_not_allowed", "Use POST");
  const token = req.headers.get("x-passport-token") ?? "";
  if (!/^mp_[A-Za-z0-9_-]{20,100}$/.test(token)) return err(401, "unauthorized", "Missing or invalid X-Passport-Token");
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BODY) return err(400, "payload_too_large", "Body must be ≤ 32 KB");
  const text = await req.text();
  if (text.length > MAX_BODY) return err(400, "payload_too_large", "Body must be ≤ 32 KB");
  let body: { tool?: unknown; args?: unknown };
  try {
    body = JSON.parse(text || "{}");
  } catch {
    return err(400, "bad_json", "Body must be JSON {tool, args}");
  }
  const base44 = createClientFromRequest(req);
  const hash = await sha256Hex(token);
  const sr = base44.asServiceRole.entities;
  let agent: Rec | undefined;
  try {
    // token_hash → agent id is immutable, so cache it; status is re-read with get() on every request.
    const cachedId = AGENT_BY_HASH.get(hash);
    if (cachedId) {
      const r = await sr.Agent.get(cachedId).catch((e: unknown) => {
        if (/rate limit/i.test(String((e as Error)?.message ?? e))) throw e;
        return null;
      });
      if (r && r.token_hash === hash) agent = r;
      else AGENT_BY_HASH.delete(hash);
    }
    if (!agent) {
      const rows = await sr.Agent.filter({ token_hash: hash }, "-created_date", 5);
      agent = (Array.isArray(rows) ? rows : rows?.items ?? []).find((r: Rec) => r.token_hash === hash);
      if (agent) AGENT_BY_HASH.set(hash, agent.id);
    }
  } catch (e) {
    return upstreamError(e);
  }
  if (!agent || agent.status !== "active" || !agent.owner_id) return err(401, "unauthorized", "Unknown or revoked connector token");
  if (rateLimited(agent.id)) return err(429, "rate_limited", `Rate limit ${RATE_CAPACITY} requests/minute exceeded`);

  const tool = typeof body?.tool === "string" ? body.tool : "";
  const fn = Object.hasOwn(TOOLS, tool) ? TOOLS[tool] : undefined;
  if (!fn) return err(400, "unknown_tool", `Unknown tool. Available: ${Object.keys(TOOLS).join(", ")}`);
  const args: Args = body.args && typeof body.args === "object" && !Array.isArray(body.args) ? { ...(body.args as Args) } : {};
  delete args.agent_id;
  delete args.user_id;
  delete args.owner_id;

  const store = new Store(base44, agent.owner_id);
  try {
    const settings = await loadSettings(store);
    // settings are always read fresh; their rev_<Entity> fields validate the isolate cache for everything else
    store.useRevs(settings);
    const grants = await store.list("Grant", { agent_id: agent.id, status: "active" });
    const nowMs = Date.now(), now = new Date(nowMs).toISOString();
    const lastWrite = LAST_SEEN_WRITE.get(agent.id) ?? 0;
    let seen: Promise<unknown> = Promise.resolve();
    if (!agent.verified_at || nowMs - lastWrite > LAST_SEEN_INTERVAL_MS || agent.last_tool !== tool) {
      LAST_SEEN_WRITE.set(agent.id, nowMs);
      seen = store.update("Agent", agent.id, { last_seen_at: now, last_tool: tool, ...(agent.verified_at ? {} : { verified_at: now }) }, agent)
        .catch((e) => console.error("last_seen update failed", String(e)));
    }
    if (settings?.global_pause && tool !== "get_my_permissions") {
      await seen;
      return err(423, "paused", "The user has paused Memory Passport. All agent access is suspended.");
    }
    const ctx: Ctx = {
      store, agent, settings, grants: grants.filter((g) => isGrantLive(g as never, nowMs)),
      provider: new BackboardProvider(store, (await secrets.get("BACKBOARD_API_KEY")) ?? ""),
    };
    try {
      return ok(await fn(ctx, args));
    } finally {
      await Promise.all([seen, store.flush()]);
    }
  } catch (e) {
    if (e instanceof ApiError) return err(e.status, e.code, e.message);
    console.error("agentApi error", tool, String((e as Error)?.stack ?? e));
    return upstreamError(e);
  }
}

const AGENT_BY_HASH = new Map<string, string>();
const SETTINGS_ID = new Map<string, string>();
const LAST_SEEN_WRITE = new Map<string, number>();
const LAST_SEEN_INTERVAL_MS = 30_000;

async function loadSettings(store: Store): Promise<Rec | null> {
  const sid = SETTINGS_ID.get(store.ownerId);
  let s = sid ? await store.get("PassportSettings", sid) : null;
  if (!s) {
    s = await store.first("PassportSettings");
    if (s) SETTINGS_ID.set(store.ownerId, s.id);
  }
  store.settingsId = s?.id;
  return s;
}

function upstreamError(e: unknown): Response {
  const msg = String((e as Error)?.message ?? e);
  console.error("agentApi upstream error", msg.slice(0, 300));
  if (/rate limit/i.test(msg)) return err(429, "upstream_rate_limited", "Memory Passport backend is busy; retry in a few seconds");
  return err(500, "internal", "Internal error");
}
