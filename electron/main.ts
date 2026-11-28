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
const integration = (...p: string[]) =>
  app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked", "integrations", ...p) : path.join(app.getAppPath(), "integrations", ...p);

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

function copyClaudeCode() {
  if (!gateway) return;
  const c = gateway.connect();
  clipboard.writeText(c.claude_code);
  void dialog.showMessageBox({
    type: "info",
    title: "Claude Code (advanced)",
    message: "Claude Code command copied.",
    detail: "Paste it into a terminal. For the Claude desktop app, use the “Connect to Claude” button in the Memory Passport window instead.",
  });
}

function buildMenus() {
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: "Open dashboard", click: showWindow },
    { label: "Copy Claude Code command (advanced)", click: copyClaudeCode },
    { type: "separator" },
    { label: "Open data folder", click: () => void shell.openPath(app.getPath("userData")) },
    { label: "Open the demo Files folder", click: () => gateway && void shell.openPath(gateway.filesDir) },
    { type: "separator" },
    { label: "Quit Memory Passport", click: () => app.quit() },
  ];
  tray = new Tray(nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }));
  tray.setToolTip(`Memory Passport — gateway on ${gateway?.url}`);
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.on("click", showWindow);

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: "File", submenu: [...items.slice(1, 6), { type: "separator" }, { role: "quit" }] },
      { label: "View", submenu: [{ role: "reload" }, { role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
      {
        label: "Help",
        submenu: [
          { label: "How Memory Passport works", click: () => void shell.openExternal("https://github.com/isharghura/memorypassport/tree/ashwin#readme") },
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
        autoSendSeconds: Number(process.env.PASSPORT_AUTO_SEND_SECONDS ?? 60),
        // Scripts must be real files on disk (not inside app.asar) so they can be run directly.
        guardScript: integration("claude-code", "passport-guard.mjs"),
        // The Claude desktop app launches this same program in plain-Node mode to run the bridge,
        // so people don't need Node.js installed.
        bridge: { command: process.execPath, args: [integration("claude-desktop", "bridge.mjs")], env: { ELECTRON_RUN_AS_NODE: "1" } },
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
