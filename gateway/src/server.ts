import path from "node:path";
import { startGateway } from "./app.js";

const g = await startGateway({
  dataDir: process.env.PASSPORT_DATA ?? "data",
  webDir: path.resolve("web/dist"),
  port: Number(process.env.PASSPORT_PORT ?? 4319),
  workspaceDir: process.env.PASSPORT_WORKSPACE,
  // Negative (e.g. -1) disables auto-send entirely: every outbound message waits for a human.
  autoReleaseSeconds: Number(process.env.PASSPORT_AUTO_RELEASE_SECONDS ?? 60),
});

const ci = g.connect();
console.log(`\n  Memory Passport gateway running\n`);
console.log(`  Dashboard:  ${g.dashboardUrl}`);
console.log(`  MCP:        ${g.url}/mcp`);
console.log(`  Workspace:  ${g.workspace}\n`);
console.log(`  Connect "${g.passport.agents()[0].name}":\n    ${ci.claude_code}\n`);
