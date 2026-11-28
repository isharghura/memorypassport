import type { Db } from "./store.js";
import { inTransaction, newId, newToken, now } from "./store.js";
import { Pg, type DbSnapshot } from "./pg.js";
import { Workspace, type FileSnapshot } from "./files.js";
import { classifySql } from "./sql.js";
import { guardDecision, type HookInput } from "./guard.js";
import { applyNeed, decide, sanitizeGrants, type Action, type Decision, type Grants, type Lease, type Taint } from "./policy.js";

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface Agent {
  id: string;
  name: string;
  token: string;
  taint: Taint[];
  created_at: number;
}

export type Proposer = (task: string, context: { tables: string[]; files: string[] }) => Promise<{
  grants: Grants;
  duration_minutes: number;
  rationale: string;
  source: "claude" | "heuristic";
}>;

export interface PassportOptions {
  autoReleaseMs: number; // delay before a clean, normal-risk outbound message is sent automatically
  maxHeldPerAgent: number;
}

const clip = (v: unknown, n = 2000): unknown => {
  if (typeof v === "string") return v.length > n ? v.slice(0, n) + `… (+${v.length - n} chars)` : v;
  if (Array.isArray(v)) return v.map((x) => clip(x, n));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x, n)]));
  return v;
};

export class Passport {
  constructor(
    readonly store: Db,
    readonly pg: Pg,
    readonly ws: Workspace,
    readonly propose: Proposer,
    readonly opts: PassportOptions = { autoReleaseMs: 60_000, maxHeldPerAgent: 25 },
  ) {}

  // ---------- agents ----------
  createAgent(name: string): Agent {
    const a = { id: newId("agt"), name, token: newToken(), created_at: now() };
    this.store.prepare(`INSERT INTO agents (id, name, token, created_at) VALUES (?, ?, ?, ?)`).run(a.id, a.name, a.token, a.created_at);
    return { ...a, taint: [] };
  }
  private rowToAgent = (r: any): Agent => ({ ...r, taint: JSON.parse(r.taint) });
  agents(): Agent[] {
    return this.store.prepare(`SELECT * FROM agents ORDER BY created_at`).all().map(this.rowToAgent);
  }
  agent(id: string): Agent | null {
    const r = this.store.prepare(`SELECT * FROM agents WHERE id = ?`).get(id);
    return r ? this.rowToAgent(r) : null;
  }
  agentByToken(token: string): Agent | null {
    const r = this.store.prepare(`SELECT * FROM agents WHERE token = ?`).get(token);
    return r ? this.rowToAgent(r) : null;
  }
  private addTaint(agentId: string, t: Taint) {
    const a = this.agent(agentId)!;
    if (!a.taint.includes(t)) {
      this.store.prepare(`UPDATE agents SET taint = ? WHERE id = ?`).run(JSON.stringify([...a.taint, t]), agentId);
    }
  }
  /** Only the human can clear taint (e.g. after starting a fresh agent conversation). */
  clearTaint(agentId: string) {
    this.store.prepare(`UPDATE agents SET taint = '[]' WHERE id = ?`).run(agentId);
  }

  // ---------- leases ----------
  private rowToLease = (r: any): Lease & { rationale: string; duration_minutes: number; created_at: number } => ({
    ...r,
    grants: JSON.parse(r.grants),
  });
  leases() {
    this.expireLeases();
    return this.store.prepare(`SELECT * FROM leases ORDER BY created_at DESC LIMIT 50`).all().map(this.rowToLease);
  }
  lease(id: string) {
    const r = this.store.prepare(`SELECT * FROM leases WHERE id = ?`).get(id);
    return r ? this.rowToLease(r) : null;
  }
  expireLeases() {
    this.store.prepare(`UPDATE leases SET status = 'expired' WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?`).run(now());
  }
  activeLease(agentId: string) {
    this.expireLeases();
    const r = this.store.prepare(`SELECT * FROM leases WHERE agent_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 1`).get(agentId);
    return r ? this.rowToLease(r) : null;
  }

  async proposeLease(agentId: string, task: string) {
    if (!this.agent(agentId)) throw new Error("unknown agent");
    const context = { tables: await this.pg.tables(), files: this.ws.list() };
    const p = await this.propose(task, context);
    const id = newId("lse");
    this.store
      .prepare(`INSERT INTO leases (id, agent_id, task, grants, rationale, status, duration_minutes, created_at) VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?)`)
      .run(id, agentId, task, JSON.stringify(sanitizeGrants(p.grants)), `${p.rationale}`, p.duration_minutes, now());
    return { ...this.lease(id)!, source: p.source };
  }

  approveLease(id: string, edits?: { grants?: Partial<Grants>; duration_minutes?: number }) {
    const l = this.lease(id);
    if (!l || l.status !== "proposed") throw new Error("lease is not awaiting approval");
    const grants = edits?.grants ? sanitizeGrants(edits.grants) : l.grants;
    const minutes = Math.max(1, Math.min(24 * 60, Math.round(edits?.duration_minutes ?? l.duration_minutes)));
    inTransaction(this.store, () => {
      this.store.prepare(`UPDATE leases SET status = 'expired' WHERE agent_id = ? AND status = 'active'`).run(l.agent_id);
      this.store
        .prepare(`UPDATE leases SET status = 'active', grants = ?, duration_minutes = ?, expires_at = ? WHERE id = ?`)
        .run(JSON.stringify(grants), minutes, now() + minutes * 60_000, id);
    });
    return this.lease(id)!;
  }

  revokeLease(id: string) {
    this.store.prepare(`UPDATE leases SET status = 'revoked' WHERE id = ? AND status IN ('active', 'proposed')`).run(id);
  }

  // ---------- access requests ----------
  accessRequests() {
    return this.store.prepare(`SELECT * FROM access_requests ORDER BY created_at DESC LIMIT 50`).all();
  }
  private raiseNeeds(agentId: string, leaseId: string | null, needs: string[], reason: string) {
    const pending = (this.store.prepare(`SELECT count(*) AS n FROM access_requests WHERE agent_id = ? AND status = 'pending'`).get(agentId) as any).n;
    if (pending >= 20) return; // an agent cannot flood the human with requests
    for (const need of needs) {
      const dup = this.store
        .prepare(`SELECT id FROM access_requests WHERE agent_id = ? AND need = ? AND status = 'pending'`)
        .get(agentId, need);
      if (!dup) {
        this.store
          .prepare(`INSERT INTO access_requests (lease_id, agent_id, need, reason, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`)
          .run(leaseId, agentId, need, reason.slice(0, 500), now());
      }
    }
  }
  decideAccess(id: number, approve: boolean) {
    const r: any = this.store.prepare(`SELECT * FROM access_requests WHERE id = ?`).get(id);
    if (!r || r.status !== "pending") throw new Error("request is not pending");
    if (approve) {
      const l = this.activeLease(r.agent_id);
      if (!l) throw new Error("agent has no active lease to expand; start a new task instead");
      const grants = applyNeed(l.grants, r.need);
      this.store.prepare(`UPDATE leases SET grants = ? WHERE id = ?`).run(JSON.stringify(grants), l.id);
    }
    this.store.prepare(`UPDATE access_requests SET status = ? WHERE id = ?`).run(approve ? "approved" : "denied", id);
  }

  // ---------- audit ----------
  private log(e: {
    agent: Agent;
    lease: Lease | null;
    tool: string;
    args: unknown;
    action: string;
    decision: string;
    reason: string;
    result?: string;
    snapshot_id?: number | bigint | null;
    outbox_id?: number | bigint | null;
  }) {
    const r = this.store
      .prepare(
        `INSERT INTO events (lease_id, agent_id, tool, args, action, decision, reason, result, snapshot_id, outbox_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.lease?.id ?? null,
        e.agent.id,
        e.tool,
        JSON.stringify(clip(e.args)),
        e.action,
        e.decision,
        e.reason,
        e.result ? String(clip(e.result, 4000)) : null,
        e.snapshot_id ?? null,
        e.outbox_id ?? null,
        now(),
      );
    return Number(r.lastInsertRowid);
  }
  events(limit = 200) {
    return this.store
      .prepare(
        `SELECT e.*, a.name AS agent_name, s.undone_at AS undone_at, o.status AS outbox_status
           FROM events e JOIN agents a ON a.id = e.agent_id
           LEFT JOIN snapshots s ON s.id = e.snapshot_id
           LEFT JOIN outbox o ON o.id = e.outbox_id
          ORDER BY e.id DESC LIMIT ?`,
      )
      .all(limit);
  }

  /** Run the policy, handle deny bookkeeping, and record the event. */
  private gate(agent: Agent, tool: string, args: unknown, action: Action) {
    const lease = this.activeLease(agent.id);
    const fresh = this.agent(agent.id)!; // re-read taint: it may have changed in this session
    const d = decide(lease, fresh.taint, action, now());
    if (d.decision === "deny" && d.need?.length) this.raiseNeeds(agent.id, lease?.id ?? null, d.need, `${tool}: ${d.reason}`);
    return { lease, d };
  }

  private denied(agent: Agent, lease: Lease | null, tool: string, args: unknown, kind: string, d: Extract<Decision, { decision: "deny" }>): ToolResult {
    this.log({ agent, lease, tool, args, action: kind, decision: "deny", reason: d.reason });
    const extra = d.need?.length
      ? ` The user has been asked to approve: ${d.need.join(", ")}. You can call request_access to explain why it is needed, then retry after approval.`
      : "";
    return { text: `DENIED by Memory Passport: ${d.reason}${extra}`, isError: true };
  }

  private snapshot(kind: "db" | "file", data: DbSnapshot | FileSnapshot) {
    const r = this.store.prepare(`INSERT INTO snapshots (kind, data, created_at) VALUES (?, ?, ?)`).run(kind, JSON.stringify(data), now());
    return Number(r.lastInsertRowid);
  }

  private hold(agent: Agent, lease: Lease | null, kind: "email" | "sql", payload: unknown, d: Extract<Decision, { decision: "hold" }>) {
    const r = this.store
      .prepare(
        `INSERT INTO outbox (lease_id, agent_id, kind, payload, risk, risk_reasons, status, release_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'held', ?, ?)`,
      )
      .run(
        lease?.id ?? null,
        agent.id,
        kind,
        JSON.stringify(payload),
        d.risk,
        JSON.stringify(d.riskReasons),
        d.autoRelease && this.opts.autoReleaseMs >= 0 ? now() + this.opts.autoReleaseMs : null,
        now(),
      );
    return Number(r.lastInsertRowid);
  }

  private heldCount(agentId: string) {
    return (this.store.prepare(`SELECT count(*) AS n FROM outbox WHERE agent_id = ? AND status = 'held'`).get(agentId) as any).n as number;
  }

  // ---------- tools exposed to agents ----------
  status(agent: Agent): ToolResult {
    const lease = this.activeLease(agent.id);
    const fresh = this.agent(agent.id)!;
    if (!lease) return { text: "No active task lease. Ask the user to start a task in the Memory Passport dashboard before using other tools." };
    const mins = lease.expires_at ? Math.max(0, Math.round((lease.expires_at - now()) / 60000)) : null;
    return {
      text: JSON.stringify(
        {
          task: lease.task,
          grants: lease.grants,
          expires_in_minutes: mins,
          session_taint: fresh.taint,
          rules: [
            "Reads inside the lease are allowed.",
            "Destructive writes are snapshotted and the user can undo them.",
            "Writes that cannot be undone, and all outbound email, are held for the user to review.",
            "Anything outside the lease is denied; use request_access to ask for more.",
          ],
        },
        null,
        2,
      ),
    };
  }

  async dbQuery(agent: Agent, sql: string): Promise<ToolResult> {
    const tool = "db_query";
    const info = classifySql(sql);
    const args = { sql };
    if (info.kind === "select") {
      const { lease, d } = this.gate(agent, tool, args, { resource: "db", op: "read", tables: info.tables });
      if (d.decision === "deny") return this.denied(agent, lease, tool, args, "read", d);
      try {
        const r = await this.pg.read(info.statement);
        this.addTaint(agent.id, "private");
        this.log({ agent, lease, tool, args, action: "read", decision: "allow", reason: d.reason, result: `${r.total} row(s)` });
        return { text: JSON.stringify({ rows: r.rows, total: r.total, truncated: r.total > r.rows.length }, null, 1) };
      } catch (e) {
        this.log({ agent, lease, tool, args, action: "read", decision: "allow", reason: d.reason, result: `error: ${(e as Error).message}` });
        return { text: `Query failed: ${(e as Error).message}`, isError: true };
      }
    }

    // Writes. A hard parse error (multiple statements, internal schemas) is denied outright.
    if (info.error && info.kind === "opaque" && /one SQL statement|internal|empty/.test(info.error)) {
      return this.denied(agent, this.activeLease(agent.id), tool, args, "write", { decision: "deny", reason: info.error });
    }
    const rev = await this.pg.reversibility(info);
    const { lease, d } = this.gate(agent, tool, args, { resource: "db", op: "write", tables: info.tables, reversible: rev.reversible, why: rev.why });
    if (d.decision === "deny") return this.denied(agent, lease, tool, args, "write", d);
    if (d.decision === "hold") {
      if (this.heldCount(agent.id) >= this.opts.maxHeldPerAgent) {
        return this.denied(agent, lease, tool, args, "write", { decision: "deny", reason: "Too many actions are already waiting for review." });
      }
      const outboxId = this.hold(agent, lease, "sql", { sql: info.statement, why: rev.why }, d);
      this.log({ agent, lease, tool, args, action: "write", decision: "hold", reason: d.reason, outbox_id: outboxId });
      return { text: `HELD by Memory Passport for human review (item #${outboxId}): ${d.reason} It has NOT been executed yet.` };
    }
    try {
      const r = await this.pg.writeWithSnapshot(info);
      const snapId = this.snapshot("db", r.snapshot);
      const id = this.log({ agent, lease, tool, args, action: "write", decision: "snapshot", reason: d.reason, result: `${r.affected} row(s) affected`, snapshot_id: snapId });
      return { text: `OK: ${r.affected} row(s) affected. (Memory Passport snapshot #${snapId} taken, event #${id}; the user can undo this.)` };
    } catch (e) {
      this.log({ agent, lease, tool, args, action: "write", decision: "snapshot", reason: d.reason, result: `error: ${(e as Error).message}` });
      return { text: `Statement failed and was rolled back: ${(e as Error).message}`, isError: true };
    }
  }

  readFile(agent: Agent, path: string): ToolResult {
    const tool = "read_file";
    let rel: string;
    try {
      rel = this.ws.resolve(path).rel;
    } catch (e) {
      return this.denied(agent, this.activeLease(agent.id), tool, { path }, "read", { decision: "deny", reason: (e as Error).message });
    }
    const { lease, d } = this.gate(agent, tool, { path }, { resource: "files", op: "read", path: rel });
    if (d.decision === "deny") return this.denied(agent, lease, tool, { path }, "read", d);
    try {
      const f = this.ws.read(rel);
      const sensitive = this.ws.isSensitive(rel);
      if (sensitive) this.addTaint(agent.id, "private");
      this.log({ agent, lease, tool, args: { path }, action: "read", decision: "allow", reason: d.reason + (sensitive ? " File is sensitive; session marked private." : ""), result: `${f.content.length} chars` });
      return { text: f.content };
    } catch (e) {
      return { text: `Read failed: ${(e as Error).message}`, isError: true };
    }
  }

  listFiles(agent: Agent, dir: string): ToolResult {
    const tool = "list_files";
    let rel = ".";
    try {
      if (dir && dir !== ".") rel = this.ws.resolve(dir).rel;
    } catch (e) {
      return this.denied(agent, this.activeLease(agent.id), tool, { dir }, "read", { decision: "deny", reason: (e as Error).message });
    }
    const { lease, d } = this.gate(agent, tool, { dir }, { resource: "files", op: "read", path: rel === "." ? "" : rel });
    // Listing the root is allowed whenever any file read is granted.
    if (d.decision === "deny" && !(rel === "." && lease?.grants.files_read)) return this.denied(agent, lease, tool, { dir }, "read", d);
    try {
      const items = this.ws.list(rel);
      this.log({ agent, lease, tool, args: { dir }, action: "read", decision: "allow", reason: "Listing within lease.", result: `${items.length} entries` });
      return { text: items.join("\n") };
    } catch (e) {
      return { text: `List failed: ${(e as Error).message}`, isError: true };
    }
  }

  private fileWrite(agent: Agent, tool: string, path: string, run: (rel: string) => FileSnapshot, args: unknown): ToolResult {
    let rel: string;
    try {
      rel = this.ws.resolve(path).rel;
    } catch (e) {
      return this.denied(agent, this.activeLease(agent.id), tool, args, "write", { decision: "deny", reason: (e as Error).message });
    }
    const { lease, d } = this.gate(agent, tool, args, { resource: "files", op: "write", path: rel, reversible: true });
    if (d.decision === "deny") return this.denied(agent, lease, tool, args, "write", d);
    try {
      const snap = run(rel);
      const snapId = this.snapshot("file", snap);
      this.log({ agent, lease, tool, args, action: "write", decision: "snapshot", reason: d.reason, result: snap.previous === null ? "created" : "modified", snapshot_id: snapId });
      return { text: `OK: ${tool === "delete_file" ? "deleted" : "wrote"} ${rel}. (Previous version saved; the user can undo this.)` };
    } catch (e) {
      return { text: `${tool} failed: ${(e as Error).message}`, isError: true };
    }
  }
  writeFile(agent: Agent, path: string, content: string) {
    return this.fileWrite(agent, "write_file", path, (rel) => this.ws.write(rel, content), { path, content });
  }
  deleteFile(agent: Agent, path: string) {
    return this.fileWrite(agent, "delete_file", path, (rel) => this.ws.remove(rel), { path });
  }

  sendEmail(agent: Agent, to: string[], subject: string, body: string): ToolResult {
    const tool = "send_email";
    const args = { to, subject, body };
    const bad = to.find((r) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r));
    if (!to.length || bad) return { text: `Invalid recipient: ${bad ?? "(none)"}`, isError: true };
    const { lease, d } = this.gate(agent, tool, args, { resource: "email", op: "send", recipients: to });
    if (d.decision === "deny") return this.denied(agent, lease, tool, args, "outbound", d);
    if (d.decision !== "hold") throw new Error("outbound must always be held");
    if (this.heldCount(agent.id) >= this.opts.maxHeldPerAgent) {
      return this.denied(agent, lease, tool, args, "outbound", { decision: "deny", reason: "Too many messages are already waiting for review." });
    }
    const outboxId = this.hold(agent, lease, "email", { to, subject, body }, d);
    this.log({ agent, lease, tool, args, action: "outbound", decision: "hold", reason: d.reason, outbox_id: outboxId });
    const when = d.autoRelease && this.opts.autoReleaseMs >= 0 ? `It will be sent in ${Math.round(this.opts.autoReleaseMs / 1000)}s unless the user stops it.` : "It will only be sent if the user approves it.";
    return { text: `QUEUED in the Memory Passport outbox (item #${outboxId}). ${when}` };
  }

  listIssues(agent: Agent): ToolResult {
    const tool = "list_issues";
    const { lease, d } = this.gate(agent, tool, {}, { resource: "issues", op: "read" });
    if (d.decision === "deny") return this.denied(agent, lease, tool, {}, "read", d);
    const rows = this.store.prepare(`SELECT id, title, author FROM issues ORDER BY id`).all();
    this.log({ agent, lease, tool, args: {}, action: "read", decision: "allow", reason: d.reason, result: `${rows.length} issues` });
    return { text: JSON.stringify(rows, null, 1) };
  }

  readIssue(agent: Agent, id: number): ToolResult {
    const tool = "read_issue";
    const { lease, d } = this.gate(agent, tool, { id }, { resource: "issues", op: "read" });
    if (d.decision === "deny") return this.denied(agent, lease, tool, { id }, "read", d);
    const row = this.store.prepare(`SELECT * FROM issues WHERE id = ?`).get(id);
    if (!row) return { text: `No issue #${id}`, isError: true };
    this.addTaint(agent.id, "untrusted");
    this.log({ agent, lease, tool, args: { id }, action: "read", decision: "allow", reason: d.reason, result: "issue body returned (untrusted)" });
    return { text: JSON.stringify(row, null, 1) };
  }

  requestAccess(agent: Agent, need: string, reason: string): ToolResult {
    const lease = this.activeLease(agent.id);
    try {
      applyNeed(lease?.grants ?? sanitizeGrants({}), need); // validates the format only
    } catch {
      return { text: "need must look like db_read:<table>, db_write:<table>, files_read:<path>, files_write:<path>, email_send:<domain> or issues_read", isError: true };
    }
    this.raiseNeeds(agent.id, lease?.id ?? null, [need], reason);
    this.log({ agent, lease, tool: "request_access", args: { need, reason }, action: "meta", decision: "allow", reason: "Access request sent to the user." });
    return { text: "Request sent. The user decides in the Memory Passport dashboard; agents cannot approve their own access." };
  }

  // ---------- Claude Code guard (PreToolUse hook for Claude's built-in tools) ----------
  claudeHook(agent: Agent, input: HookInput) {
    const fresh = this.agent(agent.id)!;
    const d = guardDecision(input, fresh.taint);
    if (d.addTaint) this.addTaint(agent.id, d.addTaint);
    // Plain reads and edits that pass are not logged, to keep the timeline readable.
    const quiet = d.decision === "pass" && !d.addTaint && !/^(Bash|PowerShell|WebFetch|WebSearch|mcp__)/.test(input.tool_name);
    if (!quiet) {
      this.log({
        agent,
        lease: this.activeLease(agent.id),
        tool: `claude:${input.tool_name}`,
        args: input.tool_input,
        action: "guard",
        decision: d.decision === "pass" ? "allow" : d.decision,
        reason: d.reason,
      });
    }
    return d;
  }

  // ---------- human-side actions ----------
  outbox() {
    return this.store
      .prepare(`SELECT o.*, a.name AS agent_name FROM outbox o JOIN agents a ON a.id = o.agent_id ORDER BY o.id DESC LIMIT 100`)
      .all()
      .map((r: any) => ({ ...r, payload: JSON.parse(r.payload), risk_reasons: JSON.parse(r.risk_reasons) }));
  }
  mailbox() {
    return this.store.prepare(`SELECT * FROM mailbox ORDER BY id DESC LIMIT 100`).all();
  }

  async release(id: number) {
    const o: any = this.store.prepare(`SELECT * FROM outbox WHERE id = ?`).get(id);
    if (!o || o.status !== "held") throw new Error("item is not held");
    // Claim it first so a concurrent auto-release tick cannot send it twice.
    const claimed = this.store.prepare(`UPDATE outbox SET status = 'releasing' WHERE id = ? AND status = 'held'`).run(id);
    if (claimed.changes === 0) throw new Error("item is not held");
    const p = JSON.parse(o.payload);
    try {
      let result: string;
      if (o.kind === "email") {
        this.store.prepare(`INSERT INTO mailbox ("to", subject, body, sent_at) VALUES (?, ?, ?, ?)`).run(p.to.join(", "), p.subject, p.body, now());
        result = `delivered to ${p.to.join(", ")}`;
      } else {
        const r = await this.pg.executeReleased(p.sql);
        result = `executed; ${r.affected} row(s) affected (no snapshot)`;
      }
      this.store.prepare(`UPDATE outbox SET status = 'released', result = ?, decided_at = ? WHERE id = ?`).run(result, now(), id);
      return result;
    } catch (e) {
      this.store.prepare(`UPDATE outbox SET status = 'failed', result = ?, decided_at = ? WHERE id = ?`).run((e as Error).message, now(), id);
      throw e;
    }
  }

  reject(id: number) {
    const r = this.store.prepare(`UPDATE outbox SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'held'`).run(now(), id);
    if (r.changes === 0) throw new Error("item is not held");
  }

  /** Called on a timer: sends clean, normal-risk messages whose delay has passed. */
  async tick() {
    const due = this.store
      .prepare(`SELECT id FROM outbox WHERE status = 'held' AND risk = 'normal' AND release_at IS NOT NULL AND release_at <= ?`)
      .all(now()) as { id: number }[];
    for (const { id } of due) await this.release(id).catch(() => undefined);
  }

  async undoEvent(eventId: number) {
    const e: any = this.store.prepare(`SELECT * FROM events WHERE id = ?`).get(eventId);
    if (!e?.snapshot_id) throw new Error("this event has nothing to undo");
    const s: any = this.store.prepare(`SELECT * FROM snapshots WHERE id = ?`).get(e.snapshot_id);
    if (s.undone_at) throw new Error("already undone");
    const data = JSON.parse(s.data);
    const msg = s.kind === "db" ? await this.pg.undo(data) : this.ws.undo(data);
    this.store.prepare(`UPDATE snapshots SET undone_at = ? WHERE id = ?`).run(now(), s.id);
    return msg;
  }
}
