#!/usr/bin/env node
// Memory Passport guard for Claude Code (PreToolUse hook). Zero dependencies.
//
// Reads the hook event from stdin, asks the local Memory Passport gateway for a decision,
// and tells Claude Code to deny or ask. It never auto-approves: with no objection it exits
// silently, so Claude Code's normal permission rules still apply.
//
// Config: --url / --token flags, or PASSPORT_URL / PASSPORT_TOKEN env vars.
// Fails CLOSED: if the gateway is unreachable, the tool call is denied (pass --fail-open to change).

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const url = flag("url") ?? process.env.PASSPORT_URL ?? "http://localhost:4319";
const token = flag("token") ?? process.env.PASSPORT_TOKEN ?? "";
const failOpen = args.includes("--fail-open");

const respond = (decision, reason) => {
  if (decision === "pass") process.exit(0);
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision, // "deny" | "ask"
        permissionDecisionReason: `[Memory Passport] ${reason}`,
      },
    }),
  );
  process.exit(0);
};

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (raw += c));
process.stdin.on("end", async () => {
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return respond("deny", "Guard received an unreadable hook event.");
  }
  try {
    const r = await fetch(`${url.replace(/\/$/, "")}/hook/claude-code`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error(`gateway returned HTTP ${r.status}`);
    const d = await r.json();
    respond(d.decision, d.reason);
  } catch (e) {
    if (failOpen) process.exit(0);
    respond("deny", `Gateway unreachable at ${url} (${e.message}). Start the Memory Passport app, or remove the hook to disable the guard.`);
  }
});
