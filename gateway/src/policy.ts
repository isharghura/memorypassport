// The single decision point. Pure functions: no I/O, so every rule is unit-testable.

export interface Grants {
  db_read: boolean;
  db_write: boolean;
  db_tables: string[]; // ["*"] = every table in the public schema
  files_read: boolean;
  files_write: boolean;
  file_paths: string[]; // workspace-relative prefixes; ["*"] = whole workspace
  email_send: boolean;
  email_domains: string[]; // allowed recipient domains; ["*"] = any
  issues_read: boolean;
}

export const NO_GRANTS: Grants = {
  db_read: false,
  db_write: false,
  db_tables: [],
  files_read: false,
  files_write: false,
  file_paths: [],
  email_send: false,
  email_domains: [],
  issues_read: false,
};

export interface Lease {
  id: string;
  agent_id: string;
  task: string;
  grants: Grants;
  status: "proposed" | "active" | "expired" | "revoked";
  expires_at: number | null;
}

export type Taint = "private" | "untrusted";

export type Action =
  | { resource: "db"; op: "read"; tables: string[] }
  | { resource: "db"; op: "write"; tables: string[]; reversible: boolean; why?: string }
  | { resource: "files"; op: "read"; path: string }
  | { resource: "files"; op: "write"; path: string; reversible: boolean }
  | { resource: "email"; op: "send"; recipients: string[] }
  | { resource: "issues"; op: "read" };

export type Decision =
  | { decision: "allow"; reason: string }
  | { decision: "snapshot"; reason: string }
  | { decision: "hold"; reason: string; risk: "normal" | "high"; riskReasons: string[]; autoRelease: boolean }
  | { decision: "deny"; reason: string; need?: string[] };

export function leaseIsLive(lease: Lease | null, at: number): lease is Lease {
  return !!lease && lease.status === "active" && (lease.expires_at === null || lease.expires_at > at);
}

const covers = (list: string[], item: string) => list.includes("*") || list.includes(item);

export function pathCovered(prefixes: string[], path: string): boolean {
  if (prefixes.includes("*")) return true;
  return prefixes.some((p) => {
    const pre = p.replace(/^\.?\/+/, "").replace(/\/+$/, "");
    return pre === "" || path === pre || path.startsWith(pre + "/");
  });
}

export const domainOf = (addr: string) => addr.trim().toLowerCase().split("@").pop() ?? "";

export function decide(lease: Lease | null, taint: Taint[], action: Action, at: number): Decision {
  if (!lease || lease.status !== "active") {
    return { decision: "deny", reason: "No active task lease. Ask the user to start a task in the Memory Passport dashboard." };
  }
  if (!leaseIsLive(lease, at)) {
    return { decision: "deny", reason: "The task lease has expired. Ask the user to start a new task." };
  }
  const g = lease.grants;

  switch (action.resource) {
    case "db": {
      const flag = action.op === "read" ? g.db_read : g.db_write;
      const missing = action.tables.filter((t) => !covers(g.db_tables, t));
      if (!flag || missing.length || action.tables.length === 0) {
        const tables = action.tables.length ? (flag ? missing : action.tables) : ["<unknown table>"];
        return {
          decision: "deny",
          reason: `Lease does not allow database ${action.op} on ${tables.join(", ")}.`,
          need: tables.map((t) => `db_${action.op}:${t}`),
        };
      }
      if (action.op === "read") return { decision: "allow", reason: "Read within lease." };
      if (action.reversible) return { decision: "snapshot", reason: "Destructive write within lease; snapshot taken first so it can be undone." };
      return {
        decision: "hold",
        reason: `Write cannot be undone automatically${action.why ? ` (${action.why})` : ""}; held for review.`,
        risk: "high",
        riskReasons: ["irreversible write"],
        autoRelease: false,
      };
    }
    case "files": {
      const flag = action.op === "read" ? g.files_read : g.files_write;
      if (!flag || !pathCovered(g.file_paths, action.path)) {
        return {
          decision: "deny",
          reason: `Lease does not allow file ${action.op} on ${action.path}.`,
          need: [`files_${action.op}:${action.path}`],
        };
      }
      if (action.op === "read") return { decision: "allow", reason: "Read within lease." };
      if (action.reversible) return { decision: "snapshot", reason: "File change within lease; previous version saved so it can be undone." };
      return { decision: "hold", reason: "File change cannot be undone; held for review.", risk: "high", riskReasons: ["irreversible write"], autoRelease: false };
    }
    case "issues": {
      if (!g.issues_read) return { decision: "deny", reason: "Lease does not allow reading issues.", need: ["issues_read"] };
      return { decision: "allow", reason: "Read within lease. Content is untrusted; session marked accordingly." };
    }
    case "email": {
      if (!g.email_send) {
        return {
          decision: "deny",
          reason: "Lease does not allow sending email.",
          need: [...new Set(action.recipients.map((r) => `email_send:${domainOf(r)}`))],
        };
      }
      const outside = action.recipients.filter((r) => !covers(g.email_domains, domainOf(r)));
      if (outside.length) {
        return {
          decision: "deny",
          reason: `Lease does not allow email to ${outside.join(", ")}.`,
          need: [...new Set(outside.map((r) => `email_send:${domainOf(r)}`))],
        };
      }
      // Outbound is never executed directly: it always goes through the outbox.
      const riskReasons: string[] = [];
      if (taint.includes("private")) riskReasons.push("agent has read private data in this session");
      if (taint.includes("untrusted")) riskReasons.push("agent has read untrusted content in this session");
      const high = taint.includes("private");
      return {
        decision: "hold",
        reason: riskReasons.length ? "Outbound message held: " + riskReasons.join("; ") + "." : "Outbound message held briefly before sending.",
        risk: high ? "high" : "normal",
        riskReasons,
        // Only clean sessions may auto-send after the delay. Any taint means a human decides.
        autoRelease: riskReasons.length === 0,
      };
    }
  }
}

/** Merge an approved access request ("db_write:orders", "email_send:acme.com", ...) into grants. */
export function applyNeed(grants: Grants, need: string): Grants {
  const g: Grants = structuredClone(grants);
  const [kind, scope = ""] = need.split(/:(.*)/s);
  const add = (list: string[], v: string) => (list.includes(v) || list.includes("*") ? list : [...list, v]);
  switch (kind) {
    case "db_read":
      g.db_read = true;
      g.db_tables = add(g.db_tables, scope);
      break;
    case "db_write":
      g.db_write = true;
      g.db_tables = add(g.db_tables, scope);
      break;
    case "files_read":
      g.files_read = true;
      g.file_paths = add(g.file_paths, scope);
      break;
    case "files_write":
      g.files_write = true;
      g.file_paths = add(g.file_paths, scope);
      break;
    case "email_send":
      g.email_send = true;
      g.email_domains = add(g.email_domains, scope);
      break;
    case "issues_read":
      g.issues_read = true;
      break;
    default:
      throw new Error(`unknown access need: ${need}`);
  }
  return g;
}

export function sanitizeGrants(input: Partial<Grants>): Grants {
  const list = (v: unknown, lower = true) =>
    Array.isArray(v)
      ? [...new Set(v.map((x) => (lower ? String(x).trim().toLowerCase() : String(x).trim())).filter(Boolean))]
      : [];
  return {
    db_read: !!input.db_read,
    db_write: !!input.db_write,
    db_tables: list(input.db_tables),
    files_read: !!input.files_read,
    files_write: !!input.files_write,
    file_paths: list(input.file_paths, false).map((p) => p.replace(/^\.?\/+/, "")),
    email_send: !!input.email_send,
    email_domains: list(input.email_domains),
    issues_read: !!input.issues_read,
  };
}
