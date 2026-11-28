import path from "node:path";
import { startGateway } from "./app.js";

const g = await startGateway({
  dataDir: process.env.PASSPORT_DATA ?? "data",
  webDir: path.resolve("web/dist"),
  port: Number(process.env.PASSPORT_PORT ?? 4319),
  filesDir: process.env.PASSPORT_FILES,
  // Negative (e.g. -1) turns off auto-send: every outgoing message waits for the person.
  autoSendSeconds: Number(process.env.PASSPORT_AUTO_SEND_SECONDS ?? 60),
});

console.log(`\n  Memory Passport is running\n`);
console.log(`  Open:   ${g.dashboardUrl}`);
console.log(`  Files:  ${g.filesDir}\n`);
console.log(`  In the window, click "Connect to Claude" to set up the Claude desktop app.\n`);
