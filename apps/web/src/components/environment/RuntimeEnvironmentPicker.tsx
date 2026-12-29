/* oxlint-disable t3code/no-untranslated-copy -- explicitly ships bilingual zh/en copy tables switched via useLocale() */
import type {
  DesktopLaunchEnvironmentMode,
  DesktopLaunchEnvironmentState,
} from "@t3tools/contracts";
import { useLocale } from "gt-react";
import { CheckIcon, LayersIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { APP_DISPLAY_NAME } from "../../branding";
import { cn } from "../../lib/utils";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { T3AppIcon } from "../T3AppIcon";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";

export interface EnvironmentPickerCopy {
  readonly isZh: boolean;
  readonly switchTitle: string;
  readonly startupSubtitle: string;
  readonly switchSubtitle: string;
  readonly refreshAria: string;
  readonly detecting: string;
  readonly wslSubtitle: string;
  readonly wslDefaultBadge: (version: number) => string;
  readonly wslVersionBadge: (version: number) => string;
  readonly wslUnavailableTitle: string;
  readonly wslNoDistroSubtitle: string;
  readonly wslNotEnabledSubtitle: string;
  readonly windowsTitle: string;
  readonly windowsSubtitle: string;
  readonly nativeBadge: string;
  readonly comboTitle: (distro: string | null) => string;
  readonly comboSubtitle: string;
  readonly hybridBadge: string;
  readonly lastUsedBadge: string;
  readonly activeBadge: string;
  readonly promptOnStartupLabel: string;
  readonly promptOnStartupDesc: string;
  readonly cancel: string;
  readonly launching: string;
  readonly switching: string;
  readonly launchButton: string;
  readonly switchButton: string;
  readonly connectingTitle: (summary: string) => string;
  readonly connectingBody: string;
  readonly unsupportedError: string;
  readonly loadErrorFallback: string;
  readonly switchErrorFallback: string;
  readonly savePromptErrorFallback: string;
  readonly sectionTitle: string;
  readonly activeEnvRowTitle: string;
  readonly activeEnvRowDesc: (label: string) => string;
  readonly tooltip: (label: string) => string;
}

const ZH_COPY: EnvironmentPickerCopy = {
  isZh: true,
  switchTitle: "切换运行环境",
  startupSubtitle: "选择本次启动要连接的运行环境，进入应用后仍可随时切换",
  switchSubtitle: "选择要切换的目标后端环境；主环境变更时将自动平滑重启连接",
  refreshAria: "刷新环境列表",
  detecting: "正在检测本地与 WSL 运行环境…",
  wslSubtitle: "在 WSL Linux 子系统中运行代理、终端与项目工作区",
  wslDefaultBadge: (v) => `默认 · WSL ${v}`,
  wslVersionBadge: (v) => `WSL ${v}`,
  wslUnavailableTitle: "WSL (Linux 子系统)",
  wslNoDistroSubtitle: "未检测到已安装的 WSL 发行版",
  wslNotEnabledSubtitle: "当前系统未启用或未检测到 WSL",
  windowsTitle: "Windows (本地原生)",
  windowsSubtitle: "直接在 Windows 宿主环境中运行代理、工具与终端",
  nativeBadge: "原生",
  comboTitle: (distro) => (distro ? `Windows + WSL (${distro})` : "Windows + WSL 同时运行"),
  comboSubtitle: "以 Windows 为主环境并同时挂载 WSL 子系统后端",
  hybridBadge: "混合",
  lastUsedBadge: "上次使用",
  activeBadge: "当前运行",
  promptOnStartupLabel: "每次启动时询问环境",
  promptOnStartupDesc: "开启后，每次启动程序时弹出环境选择窗口；关闭则直接连接上次选定的环境。",
  cancel: "取消",
  launching: "正在启动…",
  switching: "正在切换…",
  launchButton: "启动并连接",
  switchButton: "切换环境",
  connectingTitle: (summary) => `正在启动 ${summary}…`,
  connectingBody: "正在初始化后端服务并建立连接，完成后将自动打开主工作区。",
  unsupportedError: "当前环境不支持桌面端运行环境切换。",
  loadErrorFallback: "读取运行环境状态失败。",
  switchErrorFallback: "切换运行环境失败。",
  savePromptErrorFallback: "保存启动询问设置失败。",
  sectionTitle: "运行环境",
  activeEnvRowTitle: "当前后端环境",
  activeEnvRowDesc: (label) => `当前正在连接 ${label}，可随时在 WSL 与 Windows 原生环境间切换。`,
  tooltip: (label) => `运行环境：${label} · 点击切换`,
};

const EN_COPY: EnvironmentPickerCopy = {
  isZh: false,
  switchTitle: "Switch Runtime Environment",
  startupSubtitle:
    "Choose which backend environment to connect to on startup. You can switch anytime.",
  switchSubtitle:
    "Choose a target backend environment. Changing the primary environment restarts the connection.",
  refreshAria: "Refresh environments",
  detecting: "Detecting local and WSL environments…",
  wslSubtitle: "Run agents, terminals, and project workspaces inside WSL Linux",
  wslDefaultBadge: (v) => `Default · WSL ${v}`,
  wslVersionBadge: (v) => `WSL ${v}`,
  wslUnavailableTitle: "WSL (Linux Subsystem)",
  wslNoDistroSubtitle: "No installed WSL distributions were detected",
  wslNotEnabledSubtitle: "WSL is not enabled or unavailable on this machine",
  windowsTitle: "Windows (Native)",
  windowsSubtitle: "Run agents, tools, and terminals directly on Windows",
  nativeBadge: "Native",
  comboTitle: (distro) => (distro ? `Windows + WSL (${distro})` : "Windows + WSL"),
  comboSubtitle: "Use Windows as primary and mount WSL alongside it",
  hybridBadge: "Hybrid",
  lastUsedBadge: "Last used",
  activeBadge: "Active",
  promptOnStartupLabel: "Ask on startup",
  promptOnStartupDesc:
    "Show the environment picker each time the app starts. When off, reconnects to the last used environment.",
  cancel: "Cancel",
  launching: "Starting…",
  switching: "Switching…",
  launchButton: "Launch & Connect",
  switchButton: "Switch Environment",
  connectingTitle: (summary) => `Starting ${summary}…`,
  connectingBody:
    "Initializing the backend service and connecting. The workspace will open automatically.",
  unsupportedError: "Desktop runtime environment switching is not available here.",
  loadErrorFallback: "Failed to read runtime environment state.",
  switchErrorFallback: "Failed to switch runtime environment.",
  savePromptErrorFallback: "Failed to save startup prompt preference.",
  sectionTitle: "Runtime Environment",
  activeEnvRowTitle: "Active backend",
  activeEnvRowDesc: (label) =>
    `Currently connected to ${label}. Switch between WSL and native Windows anytime.`,
  tooltip: (label) => `Environment: ${label} · Click to switch`,
};

export function useEnvironmentPickerCopy(): EnvironmentPickerCopy {
  const locale = useLocale();
  return locale.toLowerCase().startsWith("zh") ? ZH_COPY : EN_COPY;
}

export function formatLaunchEnvironmentLabel(
  state: DesktopLaunchEnvironmentState,
  copy: EnvironmentPickerCopy,
): string {
  if (state.activeMode === "wsl-only") {
    const distro = state.activeDistro ?? state.configuredDistro;
    return distro ? `WSL (${distro})` : "WSL";
  }
  if (state.activeMode === "windows-and-wsl") {
    const distro = state.activeDistro ?? state.configuredDistro;
    return copy.comboTitle(distro);
  }
  return copy.windowsTitle;
}

interface EnvironmentOption {
  readonly key: string;
  readonly mode: DesktopLaunchEnvironmentMode;
  readonly distro: string | null;
  readonly title: string;
  readonly subtitle: string;
  readonly badge?: string;
  readonly iconKind: "linux" | "desktop" | "both";
  readonly disabled?: boolean;
}

function optionKey(mode: DesktopLaunchEnvironmentMode, distro: string | null): string {
  return `${mode}:${distro ?? ""}`;
}

function defaultDistroName(state: DesktopLaunchEnvironmentState): string | null {
  return (
    state.configuredDistro ??
    state.distros.find((entry) => entry.isDefault)?.name ??
    state.distros[0]?.name ??
    null
  );
}

function buildEnvironmentOptions(
  state: DesktopLaunchEnvironmentState,
  copy: EnvironmentPickerCopy,
): EnvironmentOption[] {
  const options: EnvironmentOption[] = [];

  if (state.wslAvailable && state.distros.length > 0) {
    for (const distro of state.distros) {
      options.push({
        key: optionKey("wsl-only", distro.name),
        mode: "wsl-only",
        distro: distro.name,
        title: `WSL · ${distro.name}`,
        subtitle: copy.wslSubtitle,
        badge: distro.isDefault
          ? copy.wslDefaultBadge(distro.version)
          : copy.wslVersionBadge(distro.version),
        iconKind: "linux",
      });
    }
  } else {
    options.push({
      key: optionKey("wsl-only", null),
      mode: "wsl-only",
      distro: null,
      title: copy.wslUnavailableTitle,
      subtitle: state.wslAvailable ? copy.wslNoDistroSubtitle : copy.wslNotEnabledSubtitle,
      iconKind: "linux",
      disabled: true,
    });
  }

  options.push({
    key: optionKey("windows", null),
    mode: "windows",
    distro: null,
    title: copy.windowsTitle,
    subtitle: copy.windowsSubtitle,
    badge: copy.nativeBadge,
    iconKind: "desktop",
  });

  if (state.wslAvailable && state.distros.length > 0) {
    const comboDistro = defaultDistroName(state);
    options.push({
      key: optionKey("windows-and-wsl", comboDistro),
      mode: "windows-and-wsl",
      distro: comboDistro,
      title: copy.comboTitle(comboDistro),
      subtitle: copy.comboSubtitle,
      badge: copy.hybridBadge,
      iconKind: "both",
    });
  }

  return options;
}

function resolveInitialSelectedKey(
  state: DesktopLaunchEnvironmentState,
  options: readonly EnvironmentOption[],
): string {
  const targetMode = state.awaitingStartupSelection ? state.configuredMode : state.activeMode;
  const targetDistro =
    targetMode === "windows"
      ? null
      : ((state.awaitingStartupSelection ? state.configuredDistro : state.activeDistro) ??
        defaultDistroName(state));

  const exactKey = optionKey(targetMode, targetDistro);
  const exact = options.find((opt) => opt.key === exactKey && !opt.disabled);
  if (exact) return exact.key;

  const sameMode = options.find((opt) => opt.mode === targetMode && !opt.disabled);
  if (sameMode) return sameMode.key;

  return options.find((opt) => !opt.disabled)?.key ?? options[0]?.key ?? "windows:";
}

export interface RuntimeEnvironmentPickerProps {
  readonly variant: "startup" | "dialog";
  readonly onCancel?: () => void;
  readonly onSwitched?: (state: DesktopLaunchEnvironmentState) => void;
}

export function RuntimeEnvironmentPicker({
  variant,
  onCancel,
  onSwitched,
}: RuntimeEnvironmentPickerProps) {
  const copy = useEnvironmentPickerCopy();
  const [envState, setEnvState] = useState<DesktopLaunchEnvironmentState | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [promptOnStartup, setPromptOnStartup] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyFetchedState = (next: DesktopLaunchEnvironmentState) => {
    const nextOptions = buildEnvironmentOptions(next, copy);
    setEnvState(next);
    setPromptOnStartup(next.promptOnStartup);
    setSelectedKey((prev) => {
      if (prev && nextOptions.some((opt) => opt.key === prev && !opt.disabled)) {
        return prev;
      }
      return resolveInitialSelectedKey(next, nextOptions);
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads desktop environment state from Electron IPC on mount
  useEffect(() => {
    let active = true;
    const bridge = window.desktopBridge;
    const promise = bridge?.getLaunchEnvironmentState
      ? bridge.getLaunchEnvironmentState()
      : Promise.reject(new Error(copy.unsupportedError));
    void promise
      .then((next) => {
        if (!active) return;
        const nextOptions = buildEnvironmentOptions(next, copy);
        setEnvState(next);
        setPromptOnStartup(next.promptOnStartup);
        setSelectedKey((prev) => {
          if (prev && nextOptions.some((opt) => opt.key === prev && !opt.disabled)) {
            return prev;
          }
          return resolveInitialSelectedKey(next, nextOptions);
        });
        setError(null);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : copy.loadErrorFallback);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [copy]);

  const handleRefresh = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.getLaunchEnvironmentState) {
      setError(copy.unsupportedError);
      return;
    }
    setRefreshing(true);
    setError(null);
    try {
      const next = await bridge.getLaunchEnvironmentState();
      applyFetchedState(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.loadErrorFallback);
    } finally {
      setRefreshing(false);
    }
  };

  const options = envState ? buildEnvironmentOptions(envState, copy) : [];

  const activeKey = (() => {
    if (!envState) return null;
    const mode = envState.awaitingStartupSelection ? envState.configuredMode : envState.activeMode;
    const distro =
      mode === "windows"
        ? null
        : ((envState.awaitingStartupSelection
            ? envState.configuredDistro
            : envState.activeDistro) ?? defaultDistroName(envState));
    return optionKey(mode, distro);
  })();

  const selectedOption = options.find((opt) => opt.key === selectedKey);
  const isUnchangedInDialog =
    variant === "dialog" &&
    envState !== null &&
    !envState.awaitingStartupSelection &&
    selectedOption !== undefined &&
    selectedOption.key === activeKey;

  const handleConfirm = async (explicitOption?: EnvironmentOption) => {
    const target = explicitOption ?? selectedOption;
    if (!target || target.disabled || submitting) return;
    const bridge = window.desktopBridge;
    if (!bridge?.selectLaunchEnvironment) return;

    setSubmitting(true);
    setError(null);
    try {
      const nextState = await bridge.selectLaunchEnvironment({
        mode: target.mode,
        distro: target.distro,
        promptOnStartup,
      });
      setEnvState(nextState);
      if (variant === "dialog") {
        onSwitched?.(nextState);
        const needsRelaunch =
          envState !== null &&
          ((envState.activeMode === "wsl-only") !== (target.mode === "wsl-only") ||
            (target.mode === "wsl-only" &&
              (envState.activeDistro ?? defaultDistroName(envState)) !== target.distro));
        if (!needsRelaunch) {
          setSubmitting(false);
          onCancel?.();
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.switchErrorFallback);
      setSubmitting(false);
    }
  };

  const handlePromptToggle = async (checked: boolean) => {
    setPromptOnStartup(checked);
    if (variant === "dialog" && window.desktopBridge?.setPromptEnvironmentOnStartup) {
      try {
        const next = await window.desktopBridge.setPromptEnvironmentOnStartup(checked);
        setEnvState(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : copy.savePromptErrorFallback);
      }
    }
  };

  if (variant === "startup" && submitting) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center">
        <T3AppIcon className="size-12 rounded-2xl shadow-sm" />
        <div className="flex flex-col items-center gap-2">
          <div className="inline-flex items-center gap-2 text-sm font-medium text-foreground">
            <Spinner size="sm" />
            <span>{copy.connectingTitle(selectedOption?.title ?? copy.windowsTitle)}</span>
          </div>
          <p className="max-w-xs text-xs text-muted-foreground">{copy.connectingBody}</p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col",
        variant === "startup" ? "min-h-0 flex-1 px-6 pb-6 pt-2" : "gap-4",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <T3AppIcon className="size-10 shrink-0 rounded-xl shadow-xs" />
          <div className="space-y-0.5">
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              {variant === "startup" ? APP_DISPLAY_NAME : copy.switchTitle}
            </h1>
            <p className="text-xs text-muted-foreground">
              {variant === "startup" ? copy.startupSubtitle : copy.switchSubtitle}
            </p>
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={copy.refreshAria}
          disabled={loading || refreshing || submitting}
          onClick={() => void handleRefresh()}
        >
          <RefreshCwIcon className={cn("size-3.5", refreshing && "animate-spin")} />
        </Button>
      </div>

      <div
        className={cn(
          "mt-4 flex flex-col gap-2",
          variant === "startup" && "min-h-0 flex-1 overflow-y-auto pr-0.5",
        )}
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card/60 py-10 text-xs text-muted-foreground">
            <Spinner size="sm" />
            <span>{copy.detecting}</span>
          </div>
        ) : (
          options.map((option) => {
            const isSelected = option.key === selectedKey;
            const isActive = option.key === activeKey;
            return (
              <button
                key={option.key}
                type="button"
                disabled={option.disabled || submitting}
                onClick={() => setSelectedKey(option.key)}
                onDoubleClick={() => {
                  if (variant === "startup" && !option.disabled) {
                    setSelectedKey(option.key);
                    void handleConfirm(option);
                  }
                }}
                className={cn(
                  "group relative flex w-full items-center gap-3.5 rounded-xl border px-3.5 py-3 text-left transition-colors outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                  option.disabled
                    ? "cursor-not-allowed border-border/60 bg-muted/30 opacity-60"
                    : isSelected
                      ? "border-primary/60 bg-accent/70 ring-1 ring-primary/20 ring-inset"
                      : "border-border bg-card hover:border-border/80 hover:bg-accent/40",
                )}
              >
                <div
                  className={cn(
                    "flex size-9 shrink-0 items-center justify-center rounded-lg border transition-colors",
                    isSelected
                      ? "border-primary/35 bg-primary/12 text-foreground"
                      : "border-border/80 bg-background/70 text-muted-foreground",
                  )}
                >
                  {option.iconKind === "both" ? (
                    <LayersIcon className="size-4" />
                  ) : (
                    <EnvironmentMachineIcon kind={option.iconKind} className="size-4" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-foreground">
                      {option.title}
                    </span>
                    {option.badge ? (
                      <span className="inline-flex items-center rounded-md border border-border/80 bg-background/80 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
                        {option.badge}
                      </span>
                    ) : null}
                    {isActive ? (
                      <span className="inline-flex items-center rounded-md bg-primary/15 px-1.5 py-0.5 text-3xs font-medium text-primary">
                        {variant === "startup" ? copy.lastUsedBadge : copy.activeBadge}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{option.subtitle}</p>
                </div>

                <div
                  className={cn(
                    "flex size-5 shrink-0 items-center justify-center rounded-full border transition-colors",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-background/60 text-transparent",
                  )}
                >
                  <CheckIcon className="size-3" />
                </div>
              </button>
            );
          })
        )}

        {envState?.preflightError ? (
          <div className="rounded-lg border border-warning/40 bg-warning-surface px-3 py-2 text-xs text-warning-foreground">
            {envState.preflightError}
          </div>
        ) : null}

        {error ? (
          <div className="rounded-lg border border-destructive/40 bg-error-surface px-3 py-2 text-xs text-error-foreground">
            {error}
          </div>
        ) : null}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
          <Switch
            checked={promptOnStartup}
            disabled={loading || submitting}
            onCheckedChange={(checked) => void handlePromptToggle(checked)}
            aria-label={copy.promptOnStartupLabel}
          />
          <span>{copy.promptOnStartupLabel}</span>
        </label>

        <div className="flex items-center gap-2">
          {variant === "dialog" && onCancel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={onCancel}
            >
              {copy.cancel}
            </Button>
          ) : null}
          <Button
            type="button"
            size="sm"
            disabled={
              loading ||
              submitting ||
              !selectedOption ||
              selectedOption.disabled ||
              isUnchangedInDialog
            }
            onClick={() => void handleConfirm()}
          >
            {submitting ? (
              <>
                <Spinner size="xs" />
                <span>{variant === "startup" ? copy.launching : copy.switching}</span>
              </>
            ) : variant === "startup" ? (
              copy.launchButton
            ) : (
              copy.switchButton
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
