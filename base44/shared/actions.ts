// Action registry. Every action: strict validation, human-readable consequences, server-side execution.
import type { Rec, Store } from "./store.ts";

export interface ActionContext {
  store: Store;
  settings: Rec | null;
  agentName: string;
  approvalId: string;
}

export interface ActionDef {
  description: string;
  params_schema: Record<string, string>;
  sandbox: boolean;
  /** Executed on the user's own device by the Memory Passport desktop app (after server-side approval and re-checks), not by the server. */
  local?: boolean;
  /** Returns normalized params or an error message. Pure. */
  validate(params: unknown): { ok: true; params: Record<string, unknown> } | { ok: false; error: string };
  /** Settings-dependent precondition (e.g. allow-listed recipients). Returns an error message or null. */
  precheck(params: Record<string, unknown>, settings: Rec | null): string | null;
  consequences(params: Record<string, unknown>): string;
  execute(params: Record<string, unknown>, ctx: ActionContext): Promise<Record<string, unknown>>;
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(v: unknown, name: string, min: number, max: number): string {
  if (typeof v !== "string") throw new Error(`${name} must be a string`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw new Error(`${name} must be ${min}..${max} characters`);
  return t;
}
function onlyKeys(p: Record<string, unknown>, keys: string[]) {
  const extra = Object.keys(p).filter((k) => !keys.includes(k));
  if (extra.length) throw new Error(`unexpected params: ${extra.join(", ")}`);
}
function wrap(fn: (p: Record<string, unknown>) => Record<string, unknown>) {
  return (params: unknown) => {
    if (!params || typeof params !== "object" || Array.isArray(params)) return { ok: false as const, error: "params must be an object" };
    try {
      return { ok: true as const, params: fn(params as Record<string, unknown>) };
    } catch (e) {
      return { ok: false as const, error: (e as Error).message };
    }
  };
}
function isRealDate(s: string): boolean {
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const ACTIONS: Record<string, ActionDef> = {
  "email.send": {
    description: "Send a real email via Base44 Core.SendEmail. Recipient must be on the user's allow-list (PassportSettings.email_recipients).",
    params_schema: { to: "email (allow-listed)", subject: "string 1..200", body: "string 1..5000" },
    sandbox: false,
    validate: wrap((p) => {
      onlyKeys(p, ["to", "subject", "body"]);
      const to = str(p.to, "to", 3, 254).toLowerCase();
      if (!EMAIL_RE.test(to)) throw new Error("to must be a single email address");
      return { to, subject: str(p.subject, "subject", 1, 200), body: str(p.body, "body", 1, 5000) };
    }),
    precheck(p, settings) {
      const allowed = ((settings?.email_recipients ?? []) as string[]).map((e) => String(e).toLowerCase());
      return allowed.includes(String(p.to)) ? null : "recipient is not on the user's allowed email recipients list";
    },
    consequences: (p) => `Sends a real email to ${p.to} with subject "${p.subject}" (${String(p.body).length} chars).`,
    async execute(p, ctx) {
      const err = ACTIONS["email.send"].precheck(p, ctx.settings);
      if (err) throw new Error(err);
      await ctx.store.base44.asServiceRole.integrations.Core.SendEmail({
        to: p.to,
        subject: p.subject,
        body: `${p.body}\n\n— Sent by ${ctx.agentName} via Memory Passport (approval ${ctx.approvalId})`,
      });
      return { sent: true, to: p.to };
    },
  },
  "travel.book_stay": {
    description: "SANDBOX: books a stay by creating a SandboxBooking record. No real booking or payment happens.",
    params_schema: { listing: "string 1..200", check_in: "YYYY-MM-DD", check_out: "YYYY-MM-DD (after check_in)", total_usd: "number 0..100000" },
    sandbox: true,
    validate: wrap((p) => {
      onlyKeys(p, ["listing", "check_in", "check_out", "total_usd"]);
      const listing = str(p.listing, "listing", 1, 200);
      const ci = str(p.check_in, "check_in", 10, 10), co = str(p.check_out, "check_out", 10, 10);
      if (!DATE_RE.test(ci) || !isRealDate(ci)) throw new Error("check_in must be YYYY-MM-DD");
      if (!DATE_RE.test(co) || !isRealDate(co)) throw new Error("check_out must be YYYY-MM-DD");
      if (co <= ci) throw new Error("check_out must be after check_in");
      const t = p.total_usd;
      if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 100000) throw new Error("total_usd must be a number 0..100000");
      return { listing, check_in: ci, check_out: co, total_usd: Math.round(t * 100) / 100 };
    }),
    precheck: () => null,
    consequences: (p) =>
      `SANDBOX booking of "${p.listing}" from ${p.check_in} to ${p.check_out} for $${p.total_usd} USD. No real booking or charge.`,
    async execute(p, ctx) {
      const b = await ctx.store.create("SandboxBooking", { ...p, agent_name: ctx.agentName, approval_id: ctx.approvalId });
      return { sandbox: true, booking_id: b.id, listing: p.listing, check_in: p.check_in, check_out: p.check_out, total_usd: p.total_usd };
    },
  },
  "linkedin.send_message": {
    description: "Send a LinkedIn message as the user. Executed on the user's Mac by the Memory Passport desktop app through their signed-in Safari, only after approval.",
    params_schema: { recipient_name: "string 1..100", profile_url: "https://www.linkedin.com/in/<slug>/", message: "string 1..2000" },
    sandbox: false,
    local: true,
    validate: wrap((p) => {
      onlyKeys(p, ["recipient_name", "profile_url", "message"]);
      const profile_url = str(p.profile_url, "profile_url", 10, 200);
      if (!/^https:\/\/www\.linkedin\.com\/in\/[A-Za-z0-9_%-]{1,100}\/?$/.test(profile_url)) {
        throw new Error("profile_url must look like https://www.linkedin.com/in/<slug>/");
      }
      return { recipient_name: str(p.recipient_name, "recipient_name", 1, 100), profile_url, message: str(p.message, "message", 1, 2000) };
    }),
    precheck: () => null,
    consequences: (p) =>
      `Sends a real LinkedIn message from your account to ${p.recipient_name} (${p.profile_url}), ${String(p.message).length} chars. Runs on your Mac via the Memory Passport app and Safari.`,
    execute() {
      return Promise.reject(new Error("local action: executed by the desktop app"));
    },
  },
};
