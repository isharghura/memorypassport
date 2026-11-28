// Pure, deterministic authorization engine. No I/O.

export const CATEGORIES = [
  "personal", "preferences", "projects", "work", "education", "health", "financial", "custom",
] as const;
export type Category = typeof CATEGORIES[number];
export const SENSITIVE_CATEGORIES: Category[] = ["health", "financial"];
export type Access = "read" | "write";
export type Policy = "ALLOW" | "ASK" | "DENY";
export const POLICIES: Policy[] = ["ALLOW", "ASK", "DENY"];

export function isCategory(c: unknown): c is Category {
  return typeof c === "string" && (CATEGORIES as readonly string[]).includes(c);
}

export interface AgentLike {
  id: string;
  status?: string;
  read_categories?: string[];
  write_categories?: string[];
}
export interface GrantLike {
  agent_id: string;
  category: string;
  access: string;
  expires_at?: string | null;
  status?: string;
}
export interface SettingsLike {
  global_pause?: boolean;
  locked_categories?: string[];
}

export type AccessReason = "paused" | "revoked" | "locked" | "base" | "grant" | "not_granted" | "invalid_category";
export interface AccessDecision { allowed: boolean; reason: AccessReason; expires_at?: string }

export function isGrantLive(g: GrantLike, now: number): boolean {
  if ((g.status ?? "active") !== "active") return false;
  if (!g.expires_at) return true;
  const t = Date.parse(g.expires_at);
  return Number.isFinite(t) && t > now;
}

export function effectiveAccess(
  agent: AgentLike, grants: GrantLike[], settings: SettingsLike | null | undefined,
  category: string, access: Access, now: number = Date.now(),
): AccessDecision {
  if (!isCategory(category)) return { allowed: false, reason: "invalid_category" };
  if (agent.status !== "active") return { allowed: false, reason: "revoked" };
  if (settings?.global_pause) return { allowed: false, reason: "paused" };
  if ((settings?.locked_categories ?? []).includes(category)) return { allowed: false, reason: "locked" };
  const base = access === "read" ? agent.read_categories : agent.write_categories;
  if ((base ?? []).includes(category)) return { allowed: true, reason: "base" };
  const g = grants.find((g) =>
    g.agent_id === agent.id && g.category === category && g.access === access && isGrantLive(g, now)
  );
  if (g) return { allowed: true, reason: "grant", expires_at: g.expires_at ?? undefined };
  return { allowed: false, reason: "not_granted" };
}

export const effectiveRead = (a: AgentLike, g: GrantLike[], s: SettingsLike | null | undefined, c: string, now?: number) =>
  effectiveAccess(a, g, s, c, "read", now);
export const effectiveWrite = (a: AgentLike, g: GrantLike[], s: SettingsLike | null | undefined, c: string, now?: number) =>
  effectiveAccess(a, g, s, c, "write", now);

export function readableCategories(a: AgentLike, g: GrantLike[], s: SettingsLike | null | undefined, now?: number): Category[] {
  return CATEGORIES.filter((c) => effectiveRead(a, g, s, c, now).allowed);
}
export function writableCategories(a: AgentLike, g: GrantLike[], s: SettingsLike | null | undefined, now?: number): Category[] {
  return CATEGORIES.filter((c) => effectiveWrite(a, g, s, c, now).allowed);
}

const RANK: Record<Policy, number> = { ALLOW: 0, ASK: 1, DENY: 2 };
export function stricter(a: Policy, b: Policy): Policy {
  return RANK[a] >= RANK[b] ? a : b;
}
export function isAtLeastAsStrict(next: Policy, current: Policy): boolean {
  return RANK[next] >= RANK[current];
}

export interface PolicyLike { agent_id: string; action_type: string; policy: string }

/** Strictest of global ("*") and agent-specific policy; if neither exists → ASK. */
export function effectivePolicy(
  policies: PolicyLike[], agentId: string, actionType: string,
): { policy: Policy; source: "global" | "agent" | "default" } {
  const valid = (p?: PolicyLike) => p && (POLICIES as string[]).includes(p.policy) ? p.policy as Policy : undefined;
  const g = valid(policies.find((p) => p.agent_id === "*" && p.action_type === actionType));
  const a = valid(policies.find((p) => p.agent_id === agentId && p.action_type === actionType));
  if (!g && !a) return { policy: "ASK", source: "default" };
  if (g && !a) return { policy: g, source: "global" };
  if (a && !g) return { policy: a, source: "agent" };
  const s = stricter(g!, a!);
  return { policy: s, source: s === a && s !== g ? "agent" : "global" };
}

// ---- permission change classification ----

export interface CategoryAccessChange {
  type: "category_access";
  target: string;
  category: Category;
  read?: boolean;
  write?: boolean;
  duration_minutes?: number;
}
export interface ActionPolicyChange {
  type: "action_policy";
  target: string;
  action_type: string;
  policy: Policy;
}
export type PermissionChange = CategoryAccessChange | ActionPolicyChange;

/**
 * Restriction = only removes access, or sets a policy at least as strict as the current one at that target
 * (current missing → ASK). Everything else is an escalation.
 */
export function classifyChange(change: PermissionChange, currentPolicyAtTarget?: Policy): "restriction" | "escalation" {
  if (change.type === "category_access") {
    if (change.read === true || change.write === true) return "escalation";
    return "restriction";
  }
  return isAtLeastAsStrict(change.policy, currentPolicyAtTarget ?? "ASK") ? "restriction" : "escalation";
}

/** Strict validation of a changes[] item. Returns a normalized change or an error message. */
export function parseChange(raw: unknown): PermissionChange | string {
  if (!raw || typeof raw !== "object") return "change must be an object";
  const c = raw as Record<string, unknown>;
  const target = c.target;
  if (typeof target !== "string" || !target.trim() || target.length > 100) return "change.target must be a non-empty string";
  if (c.type === "category_access") {
    if (!isCategory(c.category)) return `unknown category; valid: ${CATEGORIES.join(", ")}`;
    if (c.read !== undefined && typeof c.read !== "boolean") return "change.read must be boolean";
    if (c.write !== undefined && typeof c.write !== "boolean") return "change.write must be boolean";
    if (c.read === undefined && c.write === undefined) return "category_access change needs read and/or write";
    let duration: number | undefined;
    if (c.duration_minutes !== undefined) {
      if (typeof c.duration_minutes !== "number" || !Number.isInteger(c.duration_minutes) || c.duration_minutes < 1 || c.duration_minutes > 1440) {
        return "duration_minutes must be an integer 1..1440";
      }
      duration = c.duration_minutes;
    }
    return { type: "category_access", target: target.trim(), category: c.category, read: c.read as boolean | undefined, write: c.write as boolean | undefined, duration_minutes: duration };
  }
  if (c.type === "action_policy") {
    if (typeof c.action_type !== "string" || c.action_type.length > 64) return "change.action_type must be a string";
    if (!(POLICIES as unknown[]).includes(c.policy)) return "change.policy must be ALLOW, ASK or DENY";
    return { type: "action_policy", target: target.trim(), action_type: c.action_type, policy: c.policy as Policy };
  }
  return "change.type must be category_access or action_policy";
}

export const PRESETS: Record<string, { read: Category[]; write: Category[]; can_request_actions: boolean }> = {
  coding: { read: ["preferences", "projects", "work"], write: ["projects", "preferences"], can_request_actions: false },
  general: {
    read: ["personal", "preferences", "projects", "work", "education"],
    write: ["personal", "preferences", "projects", "work", "education"],
    can_request_actions: false,
  },
  career: { read: ["work", "education", "preferences"], write: ["work"], can_request_actions: true },
  readonly: { read: ["preferences", "projects"], write: [], can_request_actions: false },
};

export const CODING_CLIENTS = ["claude-code", "codex", "cursor", "omp"];
