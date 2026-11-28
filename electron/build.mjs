// Bundle the Electron main process (and the gateway it embeds) into one ESM file.
// npm packages stay external; electron-builder ships them in node_modules.
import { build } from "esbuild";
await build({
  entryPoints: ["electron/main.ts"],
  outfile: "electron/dist/main.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  sourcemap: true,
  logLevel: "info",
});
