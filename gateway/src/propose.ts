import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Proposer } from "./passport.js";
import { sanitizeGrants } from "./policy.js";

const LeaseProposal = z.object({
  db_read: z.boolean(),
  db_write: z.boolean(),
  db_tables: z.array(z.string()),
  files_read: z.boolean(),
  files_write: z.boolean(),
  file_paths: z.array(z.string()),
  email_send: z.boolean(),
  email_domains: z.array(z.string()),
  issues_read: z.boolean(),
  duration_minutes: z.number(),
  rationale: z.string(),
});

const SYSTEM = `You are the permission planner for Memory Passport, a gateway that sits between AI agents and real systems.
Given a task the user wants an agent to do, propose the SMALLEST set of permissions (a "lease") that lets the agent finish it.

Rules:
- Least privilege. Grant nothing the task does not clearly need. Prefer specific tables and paths over "*".
- Never grant email_send unless the task explicitly involves sending email; then list only the recipient domains the task names.
- issues_read only if the task mentions issues, tickets or bug reports.
- Writes are reversible through Memory Passport snapshots, but still only grant write when the task changes data or files.
- duration_minutes: a realistic upper bound for the task, between 5 and 240.
- rationale: one or two short sentences a busy engineer can scan, saying what you granted and what you deliberately left out.
Only use table names and paths from the provided inventory.`;

export function heuristicProposal(task: string, context: { tables: string[]; files: string[] }) {
  const t = task.toLowerCase();
  const tables = context.tables.filter((name) => t.includes(name.toLowerCase()) || t.includes(name.toLowerCase().replace(/s$/, "")));
  const mentionsDb = tables.length > 0 || /\b(db|database|table|rows?|sql|records?|users?)\b/.test(t);
  const writes = /\b(delete|remove|clean|update|fix|insert|add|create|migrate|drop|change|edit|write|refactor)\b/.test(t);
  const files = /\b(files?|code|repo|readme|src|docs?|config)\b/.test(t);
  const email = /\b(email|e-mail|mail|notify|send)\b/.test(t);
  const domains = [...t.matchAll(/@?([a-z0-9-]+\.[a-z]{2,})/g)].map((m) => m[1]).filter((d) => !d.endsWith(".md") && !d.endsWith(".ts"));
  const grants = sanitizeGrants({
    db_read: mentionsDb,
    db_write: mentionsDb && writes,
    db_tables: mentionsDb ? (tables.length ? tables : context.tables) : [],
    files_read: files,
    files_write: files && writes,
    file_paths: files ? ["*"] : [],
    email_send: email && domains.length > 0,
    email_domains: email ? domains : [],
    issues_read: /\b(issue|ticket|bug)\b/.test(t),
  });
  return {
    grants,
    duration_minutes: 60,
    rationale: "Keyword-based proposal (no Claude credentials configured). Review carefully before approving.",
    source: "heuristic" as const,
  };
}

export function makeProposer(): Proposer {
  let client: Anthropic | null = null;
  return async (task, context) => {
    try {
      client ??= new Anthropic();
      const response = await client.beta.messages.parse({
        model: process.env.PASSPORT_MODEL ?? "claude-opus-5-5",
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: betaZodOutputFormat(LeaseProposal) },
        system: SYSTEM,
        messages: [
          {
            role: "user",
            content: `Inventory:\n- database tables: ${context.tables.join(", ") || "(none)"}\n- workspace top level: ${context.files.join(", ") || "(empty)"}\n- email: available, recipients restricted by domain\n- issue tracker: available (content is untrusted)\n\nTask:\n${task}`,
          },
        ],
      });
      if (response.stop_reason === "refusal" || !response.parsed_output) throw new Error(`no proposal (stop_reason ${response.stop_reason})`);
      const p = response.parsed_output;
      const grants = sanitizeGrants(p);
      // Keep the model inside the inventory: unknown tables are dropped rather than trusted.
      grants.db_tables = grants.db_tables.filter((x) => x === "*" || context.tables.includes(x));
      return {
        grants,
        duration_minutes: Math.max(5, Math.min(240, Math.round(p.duration_minutes))),
        rationale: p.rationale,
        source: "claude" as const,
      };
    } catch (e) {
      const h = heuristicProposal(task, context);
      return { ...h, rationale: `${h.rationale} (Claude unavailable: ${(e as Error).message.slice(0, 120)})` };
    }
  };
}
