import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import type { DesktopBridgeApi, WslState } from "@hoa/contracts";
import { LocalBackendProcess } from "./LocalBackendProcess.js";
import { DesktopWslBackend } from "./wsl/DesktopWslBackend.js";
import { DesktopWslEnvironment } from "./wsl/DesktopWslEnvironment.js";
import { prepareLocalServerTree } from "./wsl/DesktopWslServerTree.js";
import { linuxPathToUncPath } from "./wsl/wslPathParsing.js";

const here = dirname(fileURLToPath(import.meta.url));
const setupUrl = "hoa://setup/";
const workbenchUrl = "hoa://workbench/";
const windows = process.platform === "win32";
const linux = process.platform === "linux";
const linuxBackend = new LocalBackendProcess();
const linuxStartup = new AbortController();
const linuxWslState: WslState = {
  enabled: false, available: false, distro: null, wslOnly: false, distros: [], preflightError: null,
};
let window: BrowserWindow | null = null;
let linuxError: string | null = null;
let linuxStart: Promise<void> | undefined;
let quitting = false;

protocol.registerSchemesAsPrivileged([
  { scheme: "hoa", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function assetRoot(kind: "server" | "web"): string {
  const override = process.env[kind === "server" ? "HOA_DESKTOP_SERVER_DIR" : "HOA_DESKTOP_WEB_DIR"];
  if (override) return resolve(override);
  if (app.isPackaged) return join(process.resourcesPath, kind);
  if (kind === "server") return join(here, "server-bundle");
  return resolve(here, "../../", kind, "dist");
}

const environment = new DesktopWslEnvironment();
const wsl = windows ? new DesktopWslBackend({
  environment,
  async resolveServerEntry(distro, _runtime, signal) {
    const source = assetRoot("server");
    const entryPath = join(source, "bin.js");
    await access(entryPath);
    const digest = createHash("sha256").update(await readFile(entryPath)).digest("hex").slice(0, 10);
    const treeVersion = process.env.HOA_DESKTOP_SERVER_VERSION ?? `${app.getVersion()}-${digest}`;
    const tree = await prepareLocalServerTree(source, app.getPath("userData"), treeVersion);
    signal.throwIfAborted();
    const path = await environment.translateWindowsPathToLinux(join(tree, "bin.js"), distro, { signal });
    if (!path) throw new Error("The staged server bundle is not accessible from WSL");
    return path;
  },
}) : null;

function getBootstraps() {
  if (wsl) return wsl.getLocalEnvironmentBootstraps();
  const local = linuxBackend.getBootstrap();
  return local ? [local] : [];
}

function startBackend(): Promise<void> {
  if (quitting) return Promise.resolve();
  if (wsl) return wsl.reconcile().then(() => undefined);
  if (!linux || linuxBackend.getBootstrap()) return Promise.resolve();
  linuxStart ??= (async () => {
    linuxError = null;
    try {
      const entry = join(assetRoot("server"), "bin.js");
      await access(entry);
      await linuxBackend.stop();
      await linuxBackend.start({ id: "local", label: "Linux", kind: "local", runningDistro: null }, () => ({
        child: spawn(process.env.HOA_DESKTOP_NODE ?? "node", [entry, "--bootstrap-fd", "0"], {
          cwd: process.env.HOME || app.getPath("home"), stdio: "pipe",
        }),
      }), linuxStartup.signal, (error) => { linuxError = error.message; });
    } catch (error) {
      linuxError = error instanceof Error ? error.message : String(error);
    }
  })().finally(() => { linuxStart = undefined; });
  return linuxStart;
}

function installRendererProtocol(): void {
  const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "font-src 'self'; img-src 'self' data:; connect-src http://127.0.0.1:* ws://127.0.0.1:*; " +
    "base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
  protocol.handle("hoa", async (request) => {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.username || url.password || url.port) return new Response(null, { status: 403 });
    const root = url.host === "setup" ? join(here, "setup") : url.host === "workbench" ? assetRoot("web") : null;
    if (!root) return new Response(null, { status: 404 });
    try {
      const asset = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname).slice(1);
      const path = resolve(root, asset);
      const fromRoot = relative(root, path);
      if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(".." + sep) || isAbsolute(fromRoot)) {
        return new Response(null, { status: 403 });
      }
      const file = await net.fetch(pathToFileURL(path).href);
      const headers = new Headers(file.headers);
      headers.set("Content-Security-Policy", csp);
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("X-Content-Type-Options", "nosniff");
      return new Response(file.body, { status: file.status, headers });
    } catch {
      return new Response("Local desktop asset is unavailable", { status: 404 });
    }
  });
}

function trustedSender(event: IpcMainEvent | IpcMainInvokeEvent, setupOnly = false): boolean {
  const frame = event.senderFrame;
  return Boolean(window && event.sender === window.webContents && frame && frame === event.sender.mainFrame &&
    (frame.url === setupUrl || (!setupOnly && frame.url === workbenchUrl)) && !quitting);
}

async function openWorkbench(): Promise<void> {
  if (!window || !getBootstraps().length) throw new Error("The local backend is not ready");
  await access(join(assetRoot("web"), "index.html"));
  await window.loadURL(workbenchUrl);
}

function installIpc(): void {
  const handle = (name: string, action: (...args: unknown[]) => unknown, setupOnly = false) => {
    ipcMain.handle(`hoa:${name}`, (event, ...args) => {
      if (!trustedSender(event, setupOnly)) throw new Error("Untrusted desktop frame");
      return action(...args);
    });
  };
  const methods: Record<Exclude<keyof DesktopBridgeApi, "getLocalEnvironmentBootstraps">, (...args: unknown[]) => unknown> = {
    getWslState: () => wsl?.getWslState() ?? linuxWslState,
    setWslBackendEnabled: (enabled) => {
      if (typeof enabled !== "boolean") throw new TypeError("Expected a boolean");
      return updateWsl(() => wsl?.setWslBackendEnabled(enabled));
    },
    setWslDistro: (distro) => {
      if (distro !== null && (typeof distro !== "string" || !distro.trim() || /[\0\\/]/.test(distro))) {
        throw new TypeError("Expected a WSL distribution name or null");
      }
      return updateWsl(() => wsl?.setWslDistro(distro));
    },
    setWslOnly: (wslOnly) => {
      if (typeof wslOnly !== "boolean") throw new TypeError("Expected a boolean");
      return updateWsl(() => wsl?.setWslOnly(wslOnly));
    },
    async pickFolder(defaultPath) {
      if (defaultPath !== undefined && (typeof defaultPath !== "string" || defaultPath.includes("\0"))) {
        throw new TypeError("Invalid default folder");
      }
      const distro = wsl?.getWslState().distro;
      const runtime = wsl?.getLinuxRuntime();
      let initial = defaultPath;
      if (distro && (initial?.startsWith("/") || (!initial && runtime))) {
        initial = linuxPathToUncPath(initial ?? runtime!.hoaHome, distro);
      }
      const result = await dialog.showOpenDialog(window!, { defaultPath: initial, properties: ["openDirectory"] });
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
    toLocalBackendPath(request) {
      if (!request || typeof request !== "object" || !("backendId" in request) || !("path" in request) ||
          typeof request.backendId !== "string" || typeof request.path !== "string" || request.path.includes("\0")) {
        return null;
      }
      if (wsl) return wsl.toLocalBackendPath(request.backendId, request.path);
      return linuxBackend.getBootstrap()?.id === request.backendId && isAbsolute(request.path) ? request.path : null;
    },
  };
  for (const [name, method] of Object.entries(methods)) handle(name, method);

  // The web client discovers the authenticated backend synchronously on load.
  ipcMain.on("hoa:getLocalEnvironmentBootstraps", (event) => {
    event.returnValue = trustedSender(event) ? getBootstraps() : [];
  });
  handle("getSetupStatus", async () => {
    const error = wsl?.getWslState().preflightError ?? linuxError ?? (!windows && !linux ? "Unsupported desktop platform" : null);
    const rendererMissing = !await access(join(assetRoot("web"), "index.html")).then(() => true, () => false);
    return {
      platform: process.platform,
      runtime: wsl?.getLinuxRuntime() ?? null,
      error: error ?? (rendererMissing ? "找不到工作台构建产物。" : null),
      canOpen: !rendererMissing && getBootstraps().length > 0,
    };
  }, true);
  handle("retryBackend", startBackend, true);
  handle("openWorkbench", () => {
    // Navigation destroys the invoking frame. Let its IPC response return first.
    setImmediate(() => { void openWorkbench().catch(() => undefined); });
  }, true);
}

async function updateWsl(action: () => Promise<WslState> | undefined): Promise<WslState> {
  const previousToken = getBootstraps()[0]?.bootstrapToken;
  const state = await action() ?? linuxWslState;
  if (window?.webContents.getURL() === workbenchUrl && getBootstraps()[0]?.bootstrapToken !== previousToken) {
    setImmediate(() => {
      void openWorkbench().catch(() => window?.loadURL(setupUrl)).catch(console.error);
    });
  }
  return state;
}

async function createWindow(): Promise<void> {
  const titleBarOptions: Partial<Electron.BrowserWindowConstructorOptions> = windows
    ? {
        titleBarStyle: "hidden",
        titleBarOverlay: {
          color: "#00000000",
          symbolColor: "#a1a1aa",
          height: 42,
        },
        autoHideMenuBar: true,
      }
    : process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {
          autoHideMenuBar: true,
        };

  window = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#0a0a0a",
    icon: join(here, "icon.png"),
    title: "The House of Agents",
    ...titleBarOptions,
    webPreferences: {
      preload: join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  const contents = window.webContents;
  contents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && (input.control || input.meta) && input.shift && input.key.toLowerCase() === "i") {
      contents.toggleDevTools();
      event.preventDefault();
    }
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  contents.on("will-attach-webview", (event) => event.preventDefault());
  window.on("closed", () => { window = null; });
  await window.loadURL(setupUrl);
  await startBackend();
  if (!quitting && getBootstraps().length) {
    await openWorkbench().catch(() => undefined);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    linuxStartup.abort();
    void (async () => {
      await linuxStart;
      await (wsl ? wsl.stop() : linuxBackend.stop());
    })().catch(console.error).finally(() => app.quit());
  });
  void app.whenReady().then(async () => {
    await session.defaultSession.setProxy({ mode: "direct" });
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    installRendererProtocol();
    installIpc();
    if (windows) {
      Menu.setApplicationMenu(null);
    } else {
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        { label: "工作台", submenu: [
          { label: "本地环境", click: () => { void window?.loadURL(setupUrl).catch(console.error); } },
          { label: "打开工作台", click: () => { void openWorkbench().catch(() => undefined); } },
          { type: "separator" },
          { label: "切换开发者工具", accelerator: "CmdOrCtrl+Shift+I", click: () => { window?.webContents.toggleDevTools(); } },
          { type: "separator" },
          { role: "quit", label: "退出" },
        ] },
        { label: "编辑", role: "editMenu" },
      ]));
    }
    await createWindow();
  }).catch((error) => {
    dialog.showErrorBox("The House of Agents", String(error));
    app.quit();
  });
}
