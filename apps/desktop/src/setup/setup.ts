/// <reference lib="dom" />

import type { DesktopBridgeApi } from "@hoa/contracts";
import type { LinuxRuntime } from "../wsl/DesktopWslEnvironment.js";

declare global {
  interface Window {
    hoaDesktop: DesktopBridgeApi;
    hoaDesktopSetup: {
      getStatus(): Promise<{ platform: string; runtime: LinuxRuntime | null; error: string | null; canOpen: boolean }>;
      retry(): Promise<void>;
      openWorkbench(): Promise<void>;
    };
  }
}

const { hoaDesktop: desktop, hoaDesktopSetup: setup } = window;

const status = document.querySelector<HTMLParagraphElement>("#status")!;
const options = document.querySelector<HTMLFieldSetElement>("#wsl")!;
const enabled = document.querySelector<HTMLInputElement>("#enabled")!;
const distro = document.querySelector<HTMLSelectElement>("#distro")!;
const runtimeInfo = document.querySelector<HTMLDListElement>("#runtime")!;
const retry = document.querySelector<HTMLButtonElement>("#retry")!;
const open = document.querySelector<HTMLButtonElement>("#open")!;
let busy = false;

async function refresh(): Promise<void> {
  const [state, info] = await Promise.all([desktop.getWslState(), setup.getStatus()]);
  if (busy) return;
  options.hidden = info.platform !== "win32";
  enabled.checked = state.enabled;
  distro.replaceChildren(new Option("自动选择 WSL2 发行版", ""));
  for (const item of state.distros) {
    const option = new Option(`${item.name} · WSL${item.version} · ${item.state}`, item.name);
    option.disabled = item.version !== 2;
    distro.add(option);
  }
  if (state.distro && !state.distros.some((item) => item.name === state.distro)) {
    const unavailable = new Option(state.distro, state.distro);
    unavailable.disabled = true;
    distro.add(unavailable);
  }
  distro.value = state.distro ?? "";
  const runtime = info.runtime;
  runtimeInfo.hidden = !runtime;
  if (runtime) {
    const fields = {
      architecture: runtime.architecture,
      node: runtime.nodeVersion ?? "未安装（需要 Node.js 24 或更高版本）",
      claude: runtime.claude ?? "未找到",
      codex: runtime.codex ?? "未找到",
      home: runtime.hoaHome,
    };
    for (const [id, text] of Object.entries(fields)) document.getElementById(id)!.textContent = text;
  }
  open.disabled = !info.canOpen;
  status.textContent = info.error ?? (info.canOpen ? "本地后端已就绪。" :
    options.hidden || state.enabled ? "正在检查本地后端…" : "WSL2 后端已停用。");
}

function showError(error: unknown): void {
  status.textContent = error instanceof Error ? error.message : String(error);
}

async function run(action: () => Promise<unknown>): Promise<void> {
  if (busy) return;
  busy = options.disabled = retry.disabled = open.disabled = true;
  status.textContent = "正在检查本地后端…";
  try {
    await action();
  } catch (error) {
    showError(error);
  } finally {
    busy = options.disabled = retry.disabled = false;
  }
  await refresh();
}

enabled.addEventListener("change", () => { void run(() => desktop.setWslBackendEnabled(enabled.checked)).catch(showError); });
distro.addEventListener("change", () => { void run(() => desktop.setWslDistro(distro.value || null)).catch(showError); });
retry.addEventListener("click", () => { void run(setup.retry).catch(showError); });
open.addEventListener("click", () => { void setup.openWorkbench().catch(showError); });
void refresh().catch(showError);
window.setInterval(() => { if (!busy) void refresh().catch(showError); }, 1500);
