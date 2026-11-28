// Redacted activity log. Summaries/details must NEVER contain memory content or action payload bodies.
import type { Store } from "./store.ts";

export type Outcome = "allowed" | "denied" | "pending" | "executed" | "failed" | "info";

export const CATEGORY_LABEL: Record<string, string> = {
  personal: "Personal", preferences: "Preferences", projects: "Projects", work: "Work",
  education: "Education", health: "Health", financial: "Financial", custom: "Custom",
};
export const catLabel = (c: string) => CATEGORY_LABEL[c] ?? c;

export async function logActivity(
  store: Store,
  ev: { agent_id?: string | null; actor: string; type: string; summary: string; outcome: Outcome; details?: Record<string, unknown> },
): Promise<void> {
  try {
    await store.create("Activity", {
      agent_id: ev.agent_id ?? "",
      actor: ev.actor,
      type: ev.type,
      summary: ev.summary.slice(0, 300),
      outcome: ev.outcome,
      details: ev.details ?? {},
    });
  } catch (e) {
    console.error("activity log failed", String(e));
  }
}
