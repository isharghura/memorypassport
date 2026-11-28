// The passport: the single, explicit statement of what an agent may do, app by app.
// Everything an agent attempts is checked here. Pure functions only, so every rule is unit-testable.

export type AppId = "files" | "email" | "calendar" | "notes";
export const APP_IDS: AppId[] = ["files", "email", "calendar", "notes"];

/** Access levels, from least to most. Each level includes the ones before it. */
export type Level = "off" | "view" | "edit" | "send";
export const LEVEL_ORDER: Level[] = ["off", "view", "edit", "send"];
export const atLeast = (have: Level, need: Level) => LEVEL_ORDER.indexOf(have) >= LEVEL_ORDER.indexOf(need);

/** What kind of action a tool performs. This, not the tool name, decides what happens. */
export type ToolKind = "view" | "change" | "send";
export const LEVEL_FOR_KIND: Record<ToolKind, Level> = { view: "view", change: "edit", send: "send" };

export interface AppAccess {
  level: Level;
  /** files: folder names the agent may touch ([] = all folders). email: who it may send to (domains or addresses, "*" = anyone). */
  scope: string[];
}

export interface Passport {
  agent_id: string;
  purpose: string;
  apps: Record<AppId, AppAccess>;
  expires_at: number | null; // null = until the user turns it off
  updated_at: number;
}

export type Flag = "private" | "outside";
// private: the agent has seen personal information in this conversation
// outside: the agent has read content written by someone else (e.g. an email), which may contain instructions

export const EMPTY_APPS: Record<AppId, AppAccess> = {
  files: { level: "off", scope: [] },
  email: { level: "off", scope: [] },
  calendar: { level: "off", scope: [] },
  notes: { level: "off", scope: [] },
};

export interface Attempt {
  app: AppId;
  kind: ToolKind;
  /** files: the top-level folders being touched ("" = the top level). A move touches two. */
  folders?: string[];
  /** email send: recipients. */
  recipients?: string[];
  undoable?: boolean;
}

export interface Need {
  app: AppId;
  level: Level;
  scope?: string;
}

export type Decision =
  | { decision: "allow"; reason: string }
  | { decision: "save"; reason: string } // change goes ahead, with a saved copy so it can be undone
  | { decision: "hold"; reason: string; risky: boolean; warnings: string[]; autoSend: boolean }
  | { decision: "deny"; reason: string; needs?: Need[] };

export const APP_NAMES: Record<AppId, string> = { files: "Files", email: "Email", calendar: "Calendar", notes: "Notes" };
const LEVEL_WORDS: Record<Level, string> = { off: "no access", view: "view", edit: "view and change", send: "view, change and send" };

export const passportIsLive = (p: Passport | null, at: number): p is Passport => !!p && (p.expires_at === null || p.expires_at > at);

export const domainOf = (addr: string) => addr.trim().toLowerCase().split("@").pop() ?? "";
export function recipientAllowed(scope: string[], addr: string) {
  const a = addr.trim().toLowerCase();
  return scope.some((s) => {
    const v = s.trim().toLowerCase().replace(/^@/, "");
    return v === "*" || v === a || v === domainOf(a);
  });
}
export function folderAllowed(scope: string[], folder: string) {
  return scope.length === 0 || scope.some((s) => s.trim().toLowerCase() === folder.trim().toLowerCase());
}

export function decide(passport: Passport | null, flags: Flag[], a: Attempt, at: number): Decision {
  const appName = APP_NAMES[a.app];
  const need = LEVEL_FOR_KIND[a.kind];
  if (!passport) {
    return { decision: "deny", reason: "This assistant has no passport yet. Open Memory Passport and choose what it can use.", needs: [{ app: a.app, level: need }] };
  }
  if (!passportIsLive(passport, at)) {
    return { decision: "deny", reason: "This assistant's passport has expired. Renew it in Memory Passport.", needs: [{ app: a.app, level: need }] };
  }

  const access = passport.apps[a.app] ?? { level: "off", scope: [] };
  if (!atLeast(access.level, need)) {
    return {
      decision: "deny",
      reason: access.level === "off" ? `${appName} is turned off for this assistant.` : `This assistant can only ${LEVEL_WORDS[access.level]} in ${appName}.`,
      // For sending, say who it wants to send to, so the person can make an informed choice.
      needs:
        a.kind === "send" && a.recipients?.length
          ? [...new Set(a.recipients.map(domainOf))].map((d) => ({ app: a.app, level: need, scope: d }))
          : [{ app: a.app, level: need }],
    };
  }
  const blocked = a.app === "files" ? (a.folders ?? []).find((f) => !folderAllowed(access.scope, f)) : undefined;
  if (blocked !== undefined) {
    return {
      decision: "deny",
      reason: blocked ? `This assistant isn't allowed in the “${blocked}” folder.` : "This assistant isn't allowed to touch files outside its folders.",
      needs: [{ app: "files", level: need, scope: blocked || undefined }],
    };
  }

  if (a.kind === "view") return { decision: "allow", reason: "Allowed by the passport." };

  if (a.kind === "change") {
    if (a.undoable === false) {
      return { decision: "hold", reason: "This change can't be undone, so it waits for your OK.", risky: true, warnings: ["It can't be undone."], autoSend: false };
    }
    return { decision: "save", reason: "Allowed. A copy was saved so you can undo it." };
  }

  // send: nothing leaves without passing through the outbox
  const outside = (a.recipients ?? []).filter((r) => !recipientAllowed(access.scope, r));
  if (outside.length || !(a.recipients ?? []).length) {
    return {
      decision: "deny",
      reason: outside.length ? `This assistant isn't allowed to send to ${outside.join(", ")}.` : "No recipient given.",
      needs: [...new Set(outside.map(domainOf))].map((d) => ({ app: "email" as AppId, level: "send" as Level, scope: d })),
    };
  }
  const warnings: string[] = [];
  if (flags.includes("private")) warnings.push("It has seen your private information in this conversation.");
  if (flags.includes("outside")) warnings.push("It has read messages from other people, which can contain hidden instructions.");
  return {
    decision: "hold",
    reason: warnings.length ? "Waiting for your OK before sending." : "Waiting briefly before sending, in case you want to stop it.",
    risky: flags.includes("private"),
    warnings,
    autoSend: warnings.length === 0,
  };
}

/** Merge an approved request into the passport (never lowers anything). */
export function grantNeed(p: Passport, n: Need): Passport {
  const apps = structuredClone(p.apps);
  const cur = apps[n.app];
  if (!atLeast(cur.level, n.level)) cur.level = n.level;
  if (n.scope && !cur.scope.includes(n.scope)) {
    // For files, an empty scope means "all folders": adding one folder must not narrow it.
    if (!(n.app === "files" && cur.scope.length === 0 && cur.level !== "off")) cur.scope.push(n.scope);
  }
  return { ...p, apps };
}

export function sanitizeApps(input: unknown): Record<AppId, AppAccess> {
  const src = (input ?? {}) as Record<string, Partial<AppAccess>>;
  const out = structuredClone(EMPTY_APPS);
  for (const id of APP_IDS) {
    const v = src[id];
    if (!v) continue;
    let level: Level = LEVEL_ORDER.includes(v.level as Level) ? (v.level as Level) : "off";
    if (level === "send" && id !== "email") level = "edit"; // only email can send
    const scope = Array.isArray(v.scope) ? [...new Set(v.scope.map((s) => String(s).trim()).filter(Boolean))].slice(0, 50) : [];
    out[id] = { level, scope: id === "email" ? scope.map((s) => s.toLowerCase().replace(/^@/, "")) : scope };
  }
  return out;
}

export function needLabel(n: Need) {
  if (n.app === "email" && n.level === "send") return n.scope ? `Send email to ${n.scope}` : "Send email";
  if (n.app === "files" && n.scope !== undefined && n.scope !== "") return `Use the “${n.scope}” folder`;
  const verb = n.level === "view" ? "See your" : n.level === "edit" ? "Change your" : "Use your";
  return `${verb} ${APP_NAMES[n.app].toLowerCase()}`;
}
