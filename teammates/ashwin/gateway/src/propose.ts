import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Suggester, Suggestion } from "./passport.js";
import { sanitizeApps } from "./policy.js";

const LevelE = z.enum(["off", "view", "edit"]);
const SuggestionSchema = z.object({
  files: LevelE,
  file_folders: z.array(z.string()),
  email: z.enum(["off", "view", "edit", "send"]),
  email_send_to: z.array(z.string()),
  calendar: LevelE,
  notes: LevelE,
  valid_minutes: z.number(),
  purpose: z.string(),
  explanation: z.string(),
});

const SYSTEM = `You help a non-technical person decide what an AI assistant may access to do one task.
Apps: files (folders: Documents, Projects, Downloads), email, calendar, notes.
Levels: off; view (read only); edit (view and change; changes can be undone); send (email only: may send messages, each one is held for review).

Rules:
- Least access. Turn on only the apps the task clearly needs, at the lowest level that works.
- "send" only if the task explicitly involves sending or replying to email, and list in email_send_to only the domains or addresses the task names. Never "*" unless the person says "anyone".
- file_folders: the folders needed, or [] only if the task really needs all of them.
- valid_minutes: a realistic time for the task, 15 to 240.
- purpose: a short title for the task (max 8 words).
- explanation: one or two friendly sentences in plain language saying what you turned on and what you left off. No jargon.`;

export function simpleSuggestion(task: string): Suggestion {
  const t = task.toLowerCase();
  const has = (re: RegExp) => re.test(t);
  const changes = has(/\b(organi[sz]e|tidy|clean|move|rename|delete|remove|edit|update|change|write|create|add|make|plan|schedule|book|draft|fix)\b/);
  const emailNeeded = has(/\b(e-?mails?|inbox|mail|messages?|reply|replies|newsletter)\b/);
  const sends = has(/\b(send|reply|respond|forward|email (him|her|them))\b/);
  const domains = [...t.matchAll(/[\w.+-]*@?([a-z0-9-]+\.[a-z]{2,})\b/g)].map((m) => m[1]).filter((d) => !/\.(md|txt|csv|pdf)$/.test(d));
  const files = has(/\b(files?|folders?|documents?|downloads?|projects?|budget|receipts?|organi[sz]e)\b/);
  const folders = ["Documents", "Projects", "Downloads"].filter((f) => t.includes(f.toLowerCase()));
  const apps = sanitizeApps({
    files: { level: files ? (changes ? "edit" : "view") : "off", scope: folders },
    email: { level: emailNeeded || sends ? (sends && domains.length ? "send" : "view") : "off", scope: sends ? domains : [] },
    calendar: { level: has(/\b(calendar|schedule|meeting|appointment|week|events?|dinner|book)\b/) ? (changes ? "edit" : "view") : "off", scope: [] },
    notes: { level: has(/\b(notes?|list|ideas?|grocer)/) ? (changes ? "edit" : "view") : "off", scope: [] },
  });
  return {
    apps,
    valid_minutes: 60,
    purpose: task.slice(0, 60),
    explanation: "Suggested from the words in your task. Check the switches before you save.",
    source: "simple",
  };
}

export function makeSuggester(): Suggester {
  let client: Anthropic | null = null;
  return async (task) => {
    try {
      client ??= new Anthropic();
      const response = await client.beta.messages.parse({
        model: process.env.PASSPORT_MODEL ?? "claude-opus-5-5",
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: betaZodOutputFormat(SuggestionSchema) },
        system: SYSTEM,
        messages: [{ role: "user", content: `Task: ${task}` }],
      });
      if (response.stop_reason === "refusal" || !response.parsed_output) throw new Error(`no suggestion (${response.stop_reason})`);
      const p = response.parsed_output;
      return {
        apps: sanitizeApps({
          files: { level: p.files, scope: p.file_folders.filter((f) => ["Documents", "Projects", "Downloads"].includes(f)) },
          email: { level: p.email, scope: p.email === "send" ? p.email_send_to.filter((x) => x !== "*") : [] },
          calendar: { level: p.calendar, scope: [] },
          notes: { level: p.notes, scope: [] },
        }),
        valid_minutes: Math.max(15, Math.min(240, Math.round(p.valid_minutes))),
        purpose: p.purpose,
        explanation: p.explanation,
        source: "claude",
      };
    } catch {
      return simpleSuggestion(task);
    }
  };
}
