/// <reference lib="dom" />

type DesktopBridgeApi = import("@hoa/contracts").DesktopBridgeApi;
type LinuxRuntime = import("./wsl/DesktopWslEnvironment.js").LinuxRuntime;

const { contextBridge, ipcRenderer } = require("electron") as typeof import("electron");
const invoke = (method: keyof DesktopBridgeApi, ...args: unknown[]) => ipcRenderer.invoke(`hoa:${method}`, ...args);

const bridge: DesktopBridgeApi = {
  getWslState: () => invoke("getWslState"),
  setWslBackendEnabled: (enabled) => invoke("setWslBackendEnabled", enabled),
  setWslDistro: (distro) => invoke("setWslDistro", distro),
  setWslOnly: (wslOnly) => invoke("setWslOnly", wslOnly),
  pickFolder: (defaultPath) => invoke("pickFolder", defaultPath),
  toLocalBackendPath: (request) => invoke("toLocalBackendPath", request),
  revealInExplorer: (request) => invoke("revealInExplorer", request),
  openPathInOs: (request) => invoke("openPathInOs", request),
  openExternal: (url) => invoke("openExternal", url),
  getLocalEnvironmentBootstraps: () => ipcRenderer.sendSync("hoa:getLocalEnvironmentBootstraps"),
  setNotificationBadge: (request) => invoke("setNotificationBadge", request),
  focusWindow: () => invoke("focusWindow"),
  requestWindowClose: () => invoke("requestWindowClose"),
  setActiveRunningCount: (count) => invoke("setActiveRunningCount", count),
};

contextBridge.exposeInMainWorld("hoaDesktop", {
  ...bridge,
  platform: process.platform,
  hasTitleBarOverlay: process.platform === "win32",
});
if (globalThis.location.href === "hoa://setup/") {
  contextBridge.exposeInMainWorld("hoaDesktopSetup", {
    getStatus: (): Promise<{ platform: string; error: string | null; runtime: LinuxRuntime | null; canOpen: boolean }> =>
      ipcRenderer.invoke("hoa:getSetupStatus"),
    retry: (): Promise<void> => ipcRenderer.invoke("hoa:retryBackend"),
    openWorkbench: (): Promise<void> => ipcRenderer.invoke("hoa:openWorkbench"),
  });
}
