import type { Db } from "./store.js";
import { inTransaction, newId, newToken, now } from "./store.js";
import type { Workspace } from "./files.js";
import { TOOL_BY_NAME, undoSnapshot, type Ctx, type Snapshot } from "./apps.js";
import {
  APP_IDS,
  APP_NAMES,
  EMPTY_APPS,
  decide,
  grantNeed,
  needLabel,
  passportIsLive,
  sanitizeApps,
  type AppAccess,
  type AppId,
  type Flag,
  type Level,
  type Need,
  type Passport as PassportDoc,
} from "./policy.js";
import { guardDecision, type HookInput } from "./guard.js";

export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface Agent {
  id: string;
  name: string;
  token: string;
  flags: Flag[];
  created_at: number;
}

export interface Suggestion {
  apps: Record<AppId, AppAccess>;
  valid_minutes: number;
  purpose: string;
  explanation: string;
  source: "claude" | "simple";
}
export type Suggester = (task: string) => Promise<Suggestion>;

export interface PassportOptions {
  autoSendMs: number; // delay before a clean outgoing message is sent automatically; negative = never
  maxWaiting: number; // per agent, to stop an agent flooding the user
}

const PAST_TO_PRESENT: Record<string, string> = {
  "Looked at": "look at", "Looked inside": "look inside", Opened: "open", Changed: "change", Created: "create", Moved: "move",
  Deleted: "delete", Searched: "search", Read: "read", Added: "add", Edited: "edit", "Wants to": "",
};
/** "Deleted the email …" → "Tried to delete the email …", for actions that were blocked. */
export function asAttempt(summary: string, prefix = "Tried to") {
  for (const [past, present] of Object.entries(PAST_TO_PRESENT)) {
    if (summary.startsWith(past + " ")) return `${prefix} ${(present ? present + " " : "") + summary.slice(past.length + 1)}`;
  }
  return `${prefix} ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`;
}

const clip = (v: unknown, n = 2000): unknown => {
  if (typeof v === "string") return v.length > n ? v.slice(0, n) + `… (+${v.length - n} chars)` : v;
  if (Array.isArray(v)) return v.map((x) => clip(x, n));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x, n)]));
  return v;
};

/** The Memory Passport engine: one gate for every action an assistant attempts. */
export class Passport {
  readonly ctx: Ctx;
  constructor(
    readonly db: Db,
    readonly ws: Workspace,
    readonly suggest: Suggester,
    readonly opts: PassportOptions = { autoSendMs: 60_000, maxWaiting: 25 },
  ) {
    this.ctx = { db, ws };
  }

  // ---------- assistants ----------
  createAgent(name: string): Agent {
    const a = { id: newId("agt"), name, token: newToken(), created_at: now() };
    inTransaction(this.db, () => {
      this.db.prepare(`INSERT INTO agents (id, name, token, created_at) VALUES (?, ?, ?, ?)`).run(a.id, a.name, a.token, a.created_at);
      this.db.prepare(`INSERT INTO passports (agent_id, purpose, apps, expires_at, updated_at) VALUES (?, '', ?, NULL, ?)`).run(a.id, JSON.stringify(EMPTY_APPS), now());
    });
    return { ...a, flags: [] };
  }
  private toAgent = (r: any): Agent => ({ ...r, flags: JSON.parse(r.flags) });
  agents(): Agent[] {
    return (this.db.prepare(`SELECT * FROM agents ORDER BY created_at`).all() as any[]).map(this.toAgent);
  }
  agent(id: string): Agent | null {
    const r = this.db.prepare(`SELECT * FROM agents WHERE id = ?`).get(id);
    return r ? this.toAgent(r) : null;
  }
  agentByToken(token: string): Agent | null {
    const r = this.db.prepare(`SELECT * FROM agents WHERE token = ?`).get(token);
    return r ? this.toAgent(r) : null;
  }
  private addFlags(agentId: string, flags: Flag[] = []) {
    if (!flags.length) return;
    const a = this.agent(agentId)!;
    const next = [...new Set([...a.flags, ...flags])];
    if (next.length !== a.flags.length) this.db.prepare(`UPDATE agents SET flags = ? WHERE id = ?`).run(JSON.stringify(next), agentId);
  }
  /** "Start fresh": only the person can do this, e.g. after starting a new conversation. */
  startFresh(agentId: string) {
    this.db.prepare(`UPDATE agents SET flags = '[]' WHERE id = ?`).run(agentId);
  }

  // ---------- passports ----------
  passport(agentId: string): PassportDoc | null {
    const r: any = this.db.prepare(`SELECT * FROM passports WHERE agent_id = ?`).get(agentId);
    return r ? { ...r, apps: { ...EMPTY_APPS, ...JSON.parse(r.apps) } } : null;
  }
  setPassport(agentId: string, input: { apps: unknown; purpose?: string; valid_minutes?: number | null }) {
    if (!this.agent(agentId)) throw new Error("unknown assistant");
    const apps = sanitizeApps(input.apps);
    const mins = input.valid_minutes === null || input.valid_minutes === undefined ? null : Math.max(1, Math.min(7 * 24 * 60, Math.round(input.valid_minutes)));
    this.db
      .prepare(`UPDATE passports SET apps = ?, purpose = ?, expires_at = ?, updated_at = ? WHERE agent_id = ?`)
      .run(JSON.stringify(apps), String(input.purpose ?? "").slice(0, 300), mins === null ? null : now() + mins * 60_000, now(), agentId);
    return this.passport(agentId)!;
  }
  turnOff(agentId: string) {
    this.db.prepare(`UPDATE passports SET apps = ?, purpose = '', expires_at = NULL, updated_at = ? WHERE agent_id = ?`).run(JSON.stringify(EMPTY_APPS), now(), agentId);
  }

  // ---------- requests for more access ----------
  requests() {
    return (this.db.prepare(`SELECT * FROM requests ORDER BY id DESC LIMIT 50`).all() as any[]).map((r) => ({ ...r, need: JSON.parse(r.need) }));
  }
  private raise(agentId: string, needs: Need[], reason: string) {
    const pending = (this.db.prepare(`SELECT count(*) AS n FROM requests WHERE agent_id = ? AND status = 'pending'`).get(agentId) as any).n;
    if (pending >= 20) return; // an assistant cannot flood the person with requests
    for (const n of needs) {
      const key = JSON.stringify(n);
      const dup = this.db.prepare(`SELECT id FROM requests WHERE agent_id = ? AND need = ? AND status = 'pending'`).get(agentId, key);
      if (!dup) {
        this.db
          .prepare(`INSERT INTO requests (agent_id, need, label, reason, status, created_at) VALUES (?, ?, ?, ?, 'pending', ?)`)
          .run(agentId, key, needLabel(n), reason.slice(0, 400), now());
      }
    }
  }
  decideRequest(id: number, allow: boolean) {
    const r: any = this.db.prepare(`SELECT * FROM requests WHERE id = ?`).get(id);
    if (!r || r.status !== "pending") throw new Error("This request was already answered.");
    if (allow) {
      const p = this.passport(r.agent_id)!;
      const next = grantNeed(p, JSON.parse(r.need));
      // An expired passport is renewed for an hour when the person grants something new.
      const expires = passportIsLive(p, now()) ? p.expires_at : now() + 60 * 60_000;
      this.db.prepare(`UPDATE passports SET apps = ?, expires_at = ?, updated_at = ? WHERE agent_id = ?`).run(JSON.stringify(next.apps), expires, now(), r.agent_id);
    }
    this.db.prepare(`UPDATE requests SET status = ? WHERE id = ?`).run(allow ? "allowed" : "denied", id);
  }

  // ---------- activity ----------
  private log(e: {
    agent: Agent;
    app: string;
    tool: string;
    args: unknown;
    kind: string;
    decision: string;
    summary: string;
    reason: string;
    result?: string;
    snapshot_id?: number;
    outbox_id?: number;
  }) {
    const r = this.db
      .prepare(
        `INSERT INTO activity (agent_id, app, tool, args, kind, decision, summary, reason, result, snapshot_id, outbox_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(e.agent.id, e.app, e.tool, JSON.stringify(clip(e.args)), e.kind, e.decision, e.summary, e.reason, e.result ?? null, e.snapshot_id ?? null, e.outbox_id ?? null, now());
    return Number(r.lastInsertRowid);
  }
  activity(limit = 200) {
    return this.db
      .prepare(
        `SELECT a.*, g.name AS agent_name, s.undone_at AS undone_at, o.status AS outbox_status
           FROM activity a JOIN agents g ON g.id = a.agent_id
           LEFT JOIN snapshots s ON s.id = a.snapshot_id
           LEFT JOIN outbox o ON o.id = a.outbox_id
          ORDER BY a.id DESC LIMIT ?`,
      )
      .all(limit);
  }

  private waitingCount(agentId: string) {
    return (this.db.prepare(`SELECT count(*) AS n FROM outbox WHERE agent_id = ? AND status = 'waiting'`).get(agentId) as any).n as number;
  }

  // ---------- the gate ----------
  callTool(agent: Agent, name: string, args: any): ToolResult {
    const tool = TOOL_BY_NAME.get(name);
    if (!tool) return { text: `Unknown tool ${name}`, isError: true };
    let attempt;
    try {
      attempt = tool.attempt(this.ctx, args);
    } catch (e) {
      const msg = (e as Error).message;
      // Path tricks are a security event, not just an error: record them.
      if (/outside|escapes|off limits|symlink|invalid path/.test(msg)) {
        this.log({ agent, app: tool.app, tool: name, args, kind: tool.kind, decision: "deny", summary: `Tried to reach something outside your files`, reason: msg });
        return { text: `BLOCKED by Memory Passport: ${msg}`, isError: true };
      }
      return { text: `Couldn't do that: ${msg}`, isError: true };
    }
    const summary = tool.summary(this.ctx, args);
    const fresh = this.agent(agent.id)!;
    const d = decide(this.passport(agent.id), fresh.flags, { app: tool.app, kind: tool.kind, ...attempt }, now());
    const base = { agent, app: tool.app, tool: name, args, kind: tool.kind, summary };

    if (d.decision === "deny") {
      if (d.needs?.length) this.raise(agent.id, d.needs, asAttempt(summary, "").trim());
      this.log({ ...base, summary: asAttempt(summary), decision: "deny", reason: d.reason });
      const asked = d.needs?.length ? ` The person has been asked whether to allow: ${d.needs.map(needLabel).join("; ")}. You can call request_access to explain why.` : "";
      return { text: `BLOCKED by Memory Passport: ${d.reason}${asked} Do not try to work around this.`, isError: true };
    }

    if (d.decision === "hold") {
      if (this.waitingCount(agent.id) >= this.opts.maxWaiting) {
        this.log({ ...base, summary: asAttempt(summary), decision: "deny", reason: "Too many things are already waiting for the person." });
        return { text: "BLOCKED by Memory Passport: too many actions are already waiting for the person's OK.", isError: true };
      }
      const autoSend = d.autoSend && this.opts.autoSendMs >= 0;
      const r = this.db
        .prepare(`INSERT INTO outbox (agent_id, tool, payload, summary, risky, warnings, status, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'waiting', ?, ?)`)
        .run(agent.id, name, JSON.stringify(args), summary, d.risky ? 1 : 0, JSON.stringify(d.warnings), autoSend ? now() + this.opts.autoSendMs : null, now());
      const outboxId = Number(r.lastInsertRowid);
      this.log({ ...base, decision: "hold", reason: d.reason, outbox_id: outboxId });
      const when = autoSend ? `It will go out in ${Math.round(this.opts.autoSendMs / 1000)} seconds unless the person stops it.` : "It will only happen if the person approves it.";
      return { text: `WAITING in the Memory Passport outbox (#${outboxId}). ${when} It has NOT happened yet.` };
    }

    try {
      const out = tool.run!(this.ctx, args);
      this.addFlags(agent.id, out.flags);
      let snapshot_id: number | undefined;
      if (d.decision === "save" && out.snapshot) {
        snapshot_id = Number(this.db.prepare(`INSERT INTO snapshots (data, created_at) VALUES (?, ?)`).run(JSON.stringify(out.snapshot), now()).lastInsertRowid);
      }
      const reason = out.flags?.includes("private") ? `${d.reason} This is private, so anything it sends now will wait for you.` : d.reason;
      this.log({ ...base, decision: d.decision, reason, result: out.result, snapshot_id });
      return { text: out.text };
    } catch (e) {
      this.log({ ...base, decision: d.decision, reason: d.reason, result: `failed: ${(e as Error).message}` });
      return { text: `Couldn't do that: ${(e as Error).message}`, isError: true };
    }
  }

  /** What the assistant is allowed to do, in words it can act on. */
  status(agent: Agent): ToolResult {
    const p = this.passport(agent.id);
    const fresh = this.agent(agent.id)!;
    if (!passportIsLive(p, now()) || APP_IDS.every((id) => p.apps[id].level === "off")) {
      return { text: "Your passport is empty or expired: you can't use any of the person's apps right now. Ask them to open Memory Passport and choose what you can use." };
    }
    const lines = APP_IDS.map((id) => {
      const a = p.apps[id];
      const scope = a.scope.length ? (id === "email" ? ` (may send only to: ${a.scope.join(", ")})` : ` (only folders: ${a.scope.join(", ")})`) : "";
      const words = { off: "OFF", view: "view only", edit: "view and change", send: "view, change and send" }[a.level];
      return `- ${APP_NAMES[id]}: ${words}${a.level !== "off" ? scope : ""}`;
    });
    const left = p.expires_at ? `Valid for ${Math.max(0, Math.round((p.expires_at - now()) / 60000))} more minutes.` : "Valid until the person turns it off.";
    return {
      text: [
        `Purpose: ${p.purpose || "(not stated)"}`,
        ...lines,
        left,
        fresh.flags.includes("private") ? "You have seen private information in this conversation, so anything you send waits for the person's OK." : "",
        "Changes are saved so the person can undo them. Anything you send waits in an outbox first.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  requestAccess(agent: Agent, app: AppId, level: Level, scope: string | undefined, reason: string): ToolResult {
    if (!APP_IDS.includes(app) || !["view", "edit", "send"].includes(level)) return { text: "Unknown app or level.", isError: true };
    const n: Need = { app, level, ...(scope ? { scope } : {}) };
    this.raise(agent.id, [n], reason);
    this.log({ agent, app, tool: "request_access", args: { app, level, scope, reason }, kind: "request", decision: "ask", summary: `Asked for permission: ${needLabel(n)}`, reason: reason.slice(0, 300) });
    return { text: "Request sent. The person decides in Memory Passport; assistants can't approve their own access." };
  }

  // ---------- outbox (things waiting for the person) ----------
  outbox() {
    return (this.db.prepare(`SELECT o.*, a.name AS agent_name FROM outbox o JOIN agents a ON a.id = o.agent_id ORDER BY o.id DESC LIMIT 100`).all() as any[]).map((r) => ({
      ...r,
      payload: JSON.parse(r.payload),
      warnings: JSON.parse(r.warnings),
      risky: !!r.risky,
    }));
  }
  release(id: number) {
    const claimed = this.db.prepare(`UPDATE outbox SET status = 'sending' WHERE id = ? AND status = 'waiting'`).run(id);
    if (claimed.changes === 0) throw new Error("This item is no longer waiting.");
    const o: any = this.db.prepare(`SELECT * FROM outbox WHERE id = ?`).get(id);
    const tool = TOOL_BY_NAME.get(o.tool)!;
    try {
      const args = JSON.parse(o.payload);
      const result = tool.deliver ? tool.deliver(this.ctx, args) : tool.run!(this.ctx, args).text;
      this.db.prepare(`UPDATE outbox SET status = 'sent', result = ?, decided_at = ? WHERE id = ?`).run(result, now(), id);
      return result;
    } catch (e) {
      this.db.prepare(`UPDATE outbox SET status = 'failed', result = ?, decided_at = ? WHERE id = ?`).run((e as Error).message, now(), id);
      throw e;
    }
  }
  cancel(id: number) {
    const r = this.db.prepare(`UPDATE outbox SET status = 'cancelled', decided_at = ? WHERE id = ? AND status = 'waiting'`).run(now(), id);
    if (r.changes === 0) throw new Error("This item is no longer waiting.");
  }
  /** Runs on a timer: sends clean messages whose short delay has passed. */
  tick() {
    const due = this.db.prepare(`SELECT id FROM outbox WHERE status = 'waiting' AND risky = 0 AND send_at IS NOT NULL AND send_at <= ?`).all(now()) as { id: number }[];
    for (const { id } of due) {
      try {
        this.release(id);
      } catch {
        /* recorded as failed */
      }
    }
  }

  undo(activityId: number) {
    const e: any = this.db.prepare(`SELECT * FROM activity WHERE id = ?`).get(activityId);
    if (!e?.snapshot_id) throw new Error("There is nothing to undo for this.");
    const s: any = this.db.prepare(`SELECT * FROM snapshots WHERE id = ?`).get(e.snapshot_id);
    if (s.undone_at) throw new Error("Already undone.");
    const msg = undoSnapshot(this.ctx, JSON.parse(s.data) as Snapshot);
    this.db.prepare(`UPDATE snapshots SET undone_at = ? WHERE id = ?`).run(now(), s.id);
    return msg;
  }

  // ---------- what's in the demo apps (for the person's view) ----------
  appData() {
    const walk = (dir: string): { path: string }[] =>
      this.ws.list(dir).flatMap((n) => (n.endsWith("/") ? walk(dir === "." ? n.slice(0, -1) : `${dir}/${n.slice(0, -1)}`) : [{ path: dir === "." ? n : `${dir}/${n}` }]));
    return {
      emails: this.db.prepare(`SELECT id, folder, from_name, from_addr, to_addr, subject, body, at FROM emails ORDER BY at DESC`).all(),
      events: this.db.prepare(`SELECT * FROM cal_events ORDER BY starts_at`).all(),
      notes: this.db.prepare(`SELECT id, title, body, private, updated_at FROM notes ORDER BY updated_at DESC`).all(),
      files: walk("."),
    };
  }

  // ---------- Claude Code guard (advanced: Claude Code's own Bash/Read/WebFetch tools) ----------
  claudeHook(agent: Agent, input: HookInput) {
    const fresh = this.agent(agent.id)!;
    const d = guardDecision(input, fresh.flags);
    if (d.addTaint) this.addFlags(agent.id, [d.addTaint]);
    const quiet = d.decision === "pass" && !d.addTaint && !/^(Bash|PowerShell|WebFetch|WebSearch|mcp__)/.test(input.tool_name);
    if (!quiet) {
      this.log({
        agent,
        app: "claude",
        tool: `claude:${input.tool_name}`,
        args: input.tool_input,
        kind: "guard",
        decision: d.decision === "pass" ? "allow" : d.decision,
        summary: `Used Claude's ${input.tool_name} tool`,
        reason: d.reason,
      });
    }
    return d;
  }
}
