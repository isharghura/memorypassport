// Memory Passport desktop app: runs the gateway in-process and shows the dashboard in a native window.
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, shell, Tray } from "electron";
import path from "node:path";
import { startGateway } from "../gateway/src/app.js";

type Gateway = Awaited<ReturnType<typeof startGateway>>;
let gateway: Gateway | null = null;
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

const iconPath = () => path.join(app.getAppPath(), "build", "icon.png");

function showWindow() {
  if (!gateway) return;
  if (win) {
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#0b0f17",
    title: "Memory Passport",
    icon: iconPath(),
    autoHideMenuBar: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // Only the local dashboard may load in this window; anything else opens in the real browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith(gateway!.url)) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  void win.loadURL(gateway.dashboardUrl);
  // Closing the window keeps the gateway running in the tray so agents stay protected.
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win?.hide();
    }
  });
  win.on("closed", () => (win = null));
}

function copyConnect() {
  if (!gateway) return;
  const c = gateway.connect();
  clipboard.writeText(c.claude_code);
  void dialog.showMessageBox({
    type: "info",
    title: "Connect Claude Code",
    message: "Connect command copied to the clipboard.",
    detail: `Paste it into a terminal:\n\n${c.claude_code}\n\nTo also put Claude Code's own tools behind Memory Passport, see Help → Claude Code guard.`,
  });
}

function copyGuard() {
  if (!gateway) return;
  const c = gateway.connect();
  clipboard.writeText(JSON.stringify(c.guard_hook, null, 2));
  void dialog.showMessageBox({
    type: "info",
    title: "Claude Code guard",
    message: "Hook settings copied to the clipboard.",
    detail:
      "Merge them into ~/.claude/settings.json (all projects) or .claude/settings.json in a project. " +
      "Claude Code's own Bash, Read, WebFetch and third-party MCP tools will then be checked by Memory Passport. Requires Node.js on PATH.",
  });
}

function buildMenus() {
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: "Open dashboard", click: showWindow },
    { label: "Copy Claude Code connect command", click: copyConnect },
    { label: "Copy Claude Code guard (hook) settings", click: copyGuard },
    { type: "separator" },
    { label: "Open data folder", click: () => void shell.openPath(app.getPath("userData")) },
    { label: "Open agent workspace", click: () => gateway && void shell.openPath(gateway.workspace) },
    { type: "separator" },
    { label: "Quit Memory Passport", click: () => app.quit() },
  ];
  tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }));
  tray.setToolTip(`Memory Passport — gateway on ${gateway?.url}`);
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.on("click", showWindow);

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: "File", submenu: [...items.slice(1, 7), { type: "separator" }, { role: "quit" }] },
      { label: "View", submenu: [{ role: "reload" }, { role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
      {
        label: "Help",
        submenu: [
          { label: "Claude Code guard", click: () => void shell.openExternal("https://github.com/isharghura/memorypassport/tree/ashwin#use-it-with-claude") },
          { label: `Gateway: ${gateway?.url}`, enabled: false },
        ],
      },
    ]),
  );
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);

  app.whenReady().then(async () => {
    try {
      const opts = {
        dataDir: path.join(app.getPath("userData"), "data"),
        webDir: path.join(app.getAppPath(), "web", "dist"),
        autoReleaseSeconds: Number(process.env.PASSPORT_AUTO_RELEASE_SECONDS ?? 60),
        // The hook script must be a real file on disk (not inside app.asar) so `node` can run it.
        guardScript: app.isPackaged
          ? path.join(process.resourcesPath, "app.asar.unpacked", "integrations", "claude-code", "passport-guard.mjs")
          : path.join(app.getAppPath(), "integrations", "claude-code", "passport-guard.mjs"),
      };
      // A fixed port keeps agent configs stable; fall back to any free port if it is taken.
      gateway = await startGateway({ ...opts, port: Number(process.env.PASSPORT_PORT ?? 4319), allowPortFallback: true });
    } catch (e) {
      dialog.showErrorBox("Memory Passport could not start", String((e as Error).stack ?? e));
      app.exit(1);
      return;
    }
    buildMenus();
    showWindow();
  });

  app.on("activate", showWindow);
  app.on("window-all-closed", () => {
    /* stay alive in the tray */
  });
  app.on("before-quit", async (e) => {
    if (gateway && !quitting) {
      quitting = true;
      e.preventDefault();
      await gateway.stop().catch(() => undefined);
      gateway = null;
      app.quit();
    }
    quitting = true;
  });
}
