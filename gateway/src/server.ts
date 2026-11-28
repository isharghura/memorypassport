import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { Passport } from "./passport.js";
import { buildApi, connectInstructions } from "./api.js";
import { Workspace } from "./files.js";
import { handleMcp } from "./mcp.js";
import { Pg } from "./pg.js";
import { makeProposer } from "./propose.js";
import { seedDatabase, seedIssues, seedWorkspace } from "./seed.js";
import { openStore } from "./store.js";

const PORT = Number(process.env.PASSPORT_PORT ?? 4319);
const HOST = "127.0.0.1"; // never exposed beyond this machine
const PUBLIC_URL = `http://localhost:${PORT}`;
const DATA = path.resolve(process.env.PASSPORT_DATA ?? "data");
const WORKSPACE = path.resolve(process.env.PASSPORT_WORKSPACE ?? path.join(DATA, "workspace"));

fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });

// The admin key lives outside the agent workspace with owner-only permissions.
const keyFile = path.join(DATA, "admin.key");
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(24).toString("base64url"), { mode: 0o600 });
const adminKey = fs.readFileSync(keyFile, "utf8").trim();

const store = openStore(path.join(DATA, "passport.db"));
const pg = await Pg.open(path.join(DATA, "pg"));
const ws = new Workspace(WORKSPACE);
await seedDatabase(pg);
seedIssues(store);
seedWorkspace(ws.root);

const passport = new Passport(store, pg, ws, makeProposer(), {
  // Negative (e.g. -1) disables auto-send entirely: every outbound message waits for a human.
  autoReleaseMs: Number(process.env.PASSPORT_AUTO_RELEASE_SECONDS ?? 60) * 1000,
  maxHeldPerAgent: 25,
});
if (passport.agents().length === 0) passport.createAgent("Claude Code");
setInterval(() => void passport.tick(), 2000);

const app = new Hono();
app.all("/mcp", (c) => handleMcp(passport, c.req.raw));
app.route("/api", buildApi(passport, adminKey, PUBLIC_URL));
app.use("/*", serveStatic({ root: path.relative(process.cwd(), path.resolve("web/dist")) || "." }));
app.get("*", serveStatic({ path: path.relative(process.cwd(), path.resolve("web/dist/index.html")) }));

serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => {
  const first = passport.agents()[0];
  const ci = connectInstructions(PUBLIC_URL, first.name, first.token);
  console.log(`\n  Memory Passport gateway running\n`);
  console.log(`  Dashboard:  ${PUBLIC_URL}/#key=${adminKey}`);
  console.log(`  MCP:        ${PUBLIC_URL}/mcp`);
  console.log(`  Workspace:  ${ws.root}\n`);
  console.log(`  Connect "${first.name}":\n    ${ci.claude_code}\n`);
});
