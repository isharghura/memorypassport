import { serve } from "@hono/node-server";
import { Hono } from "hono";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Passport } from "./passport.js";
import { buildApi, connectInstructions } from "./api.js";
import { Workspace } from "./files.js";
import { handleMcp } from "./mcp.js";
import { Pg } from "./pg.js";
import { makeProposer } from "./propose.js";
import { seedDatabase, seedIssues, seedWorkspace } from "./seed.js";
import { openStore } from "./store.js";

export interface GatewayOptions {
  dataDir: string;
  webDir: string; // built dashboard (web/dist)
  port?: number; // 0 = any free port
  workspaceDir?: string;
  autoReleaseSeconds?: number; // negative disables auto-send
  allowPortFallback?: boolean;
  guardScript?: string; // absolute path to integrations/claude-code/passport-guard.mjs
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export async function startGateway(opts: GatewayOptions) {
  const DATA = path.resolve(opts.dataDir);
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });

  // The admin key lives outside the agent workspace with owner-only permissions.
  const keyFile = path.join(DATA, "admin.key");
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(24).toString("base64url"), { mode: 0o600 });
  const adminKey = fs.readFileSync(keyFile, "utf8").trim();

  const store = openStore(path.join(DATA, "passport.db"));
  const pg = await Pg.open(path.join(DATA, "pg"));
  const ws = new Workspace(path.resolve(opts.workspaceDir ?? path.join(DATA, "workspace")));
  await seedDatabase(pg);
  seedIssues(store);
  seedWorkspace(ws.root);

  const passport = new Passport(store, pg, ws, makeProposer(), {
    autoReleaseMs: (opts.autoReleaseSeconds ?? 60) * 1000,
    maxHeldPerAgent: 25,
  });
  if (passport.agents().length === 0) passport.createAgent("Claude Code");
  const timer = setInterval(() => void passport.tick(), 2000);

  const webRoot = path.resolve(opts.webDir);
  const app = new Hono();
  app.all("/mcp", (c) => handleMcp(passport, c.req.raw));
  // Claude Code PreToolUse hook. Authenticated with the agent's own token, like /mcp.
  app.post("/hook/claude-code", async (c) => {
    const auth = c.req.header("authorization") ?? "";
    const agent = auth.startsWith("Bearer ") ? passport.agentByToken(auth.slice(7).trim()) : null;
    if (!agent) return c.json({ error: "unknown agent token" }, 401);
    const input = await c.req.json().catch(() => null);
    if (!input || typeof input.tool_name !== "string") return c.json({ decision: "deny", reason: "malformed hook event" });
    return c.json(passport.claudeHook(agent, input));
  });
  // publicUrl is filled in once the port is known
  let publicUrl = "";
  const guardScript = path.resolve(opts.guardScript ?? "integrations/claude-code/passport-guard.mjs");
  app.route("/api", buildApi(passport, adminKey, () => publicUrl, guardScript));
  app.get("*", (c) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, "");
    let file = path.resolve(webRoot, rel || "index.html");
    if (!file.startsWith(webRoot + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(webRoot, "index.html"); // SPA fallback
    }
    if (!fs.existsSync(file)) return c.text("Dashboard not built. Run: npm run build", 500);
    return c.body(fs.readFileSync(file), 200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
  });

  const listen = (port: number) =>
    new Promise<ReturnType<typeof serve>>((resolve, reject) => {
      const s = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, () => resolve(s));
      s.once("error", reject);
    });
  const wanted = opts.port ?? 4319;
  // If the preferred port is busy (e.g. another copy is running), fall back to any free port.
  const server = await listen(wanted).catch((e) => (opts.allowPortFallback && wanted !== 0 ? listen(0) : Promise.reject(e)));
  const port = (server.address() as AddressInfo).port;
  publicUrl = `http://localhost:${port}`;

  return {
    passport,
    port,
    url: publicUrl,
    adminKey,
    dashboardUrl: `${publicUrl}/#key=${adminKey}`,
    workspace: ws.root,
    connect: () => {
      const a = passport.agents()[0];
      return connectInstructions(publicUrl, a.name, a.token, guardScript);
    },
    async stop() {
      clearInterval(timer);
      await new Promise((r) => server.close(() => r(undefined)));
      await pg.pg.close();
      store.close();
    },
  };
}
