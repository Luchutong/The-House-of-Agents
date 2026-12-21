/*
 * Appearance Settings Panel ported from T3 Code's AppearanceSettingsPanel, ThemeSettings,
 * ThemeWireframe, ThemePreviewCircles, and TypographySettings (MIT License, Copyright (c) 2026 T3 Tools Inc.).
 */
import { Bell, Check, Monitor, Moon, RotateCcw, Sun, Volume2 } from "lucide-react";
import { useState } from "react";
import {
  BUILT_IN_THEMES,
  DEFAULT_APPEARANCE,
  MONO_FONT_PRESETS,
  SANS_FONT_PRESETS,
  resolveAppearanceMode,
  type AppearanceMode,
  type AppearanceSettings,
  type ChatWidthMode,
  type ResolvedThemeMode,
  type ThemePalette,
} from "../config/appearance";
import { cn } from "../lib/cn";
import {
  NOTIFICATION_MODE_OPTIONS,
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationCue,
  unlockNotificationAudio,
  type NotificationMode,
} from "../lib/notifications";
import { Button } from "./ui/primitives";

function ThemeWireframePane({
  colors,
  clip,
}: {
  colors: ThemePalette;
  clip?: "left" | "right";
}) {
  const line = "rgb(127 127 127 / 0.25)";
  return (
    <span
      className="absolute inset-0"
      style={
        clip === undefined
          ? undefined
          : {
              clipPath:
                clip === "left"
                  ? "polygon(0 0, calc(50% - 1px) 0, calc(50% - 1px) 100%, 0 100%)"
                  : "polygon(calc(50% + 1px) 0, 100% 0, 100% 100%, calc(50% + 1px) 100%)",
            }
      }
    >
      <span className="absolute inset-0" style={{ backgroundColor: colors.canvas }} />
      <span
        className="absolute inset-y-0 left-0 w-[22%]"
        style={{ backgroundColor: colors.sidebar, boxShadow: `inset -1px 0 0 ${line}` }}
      />
      <span
        className="absolute left-[3%] top-[8%] h-[8%] w-[16%] rounded-sm"
        style={{ backgroundColor: colors.surface, boxShadow: `inset 0 0 0 1px ${line}` }}
      />
      <span
        className="absolute left-[3%] top-[22%] h-[7%] w-[16%] rounded-sm"
        style={{ backgroundColor: colors.accentSurface }}
      />
      <span
        className="absolute left-[3%] top-[32%] h-[7%] w-[16%] rounded-sm"
        style={{ backgroundColor: colors.messageSurface, opacity: 0.7 }}
      />
      <span
        className="absolute left-[3%] top-[42%] h-[7%] w-[16%] rounded-sm"
        style={{ backgroundColor: colors.messageSurface, opacity: 0.5 }}
      />
      <span
        className="absolute right-[28%] top-[11%] h-[9%] w-[24%] rounded-md"
        style={{ backgroundColor: colors.messageSurface }}
      />
      <span
        className="absolute left-[27%] top-[28%] h-[5%] w-[34%] rounded-xs"
        style={{ backgroundColor: line }}
      />
      <span
        className="absolute left-[27%] top-[38%] h-[5%] w-[26%] rounded-xs"
        style={{ backgroundColor: line }}
      />
      <span
        className="absolute bottom-[8%] left-[26%] right-[6%] flex h-[15%] items-center justify-between rounded-sm px-1"
        style={{ backgroundColor: colors.surface, boxShadow: `inset 0 0 0 1px ${line}` }}
      >
        <span className="block h-[26%] w-[34%] rounded-full" style={{ backgroundColor: line, opacity: 0.7 }} />
        <span className="block aspect-square h-[58%] rounded-full" style={{ backgroundColor: colors.messageAction }} />
      </span>
      <span
        className="absolute right-[5%] top-[8%] h-[46%] w-[20%] rounded-md"
        style={{
          backgroundColor: colors.surface,
          boxShadow: `inset 0 0 0 1px ${line}, 0 2px 5px rgb(0 0 0 / 0.14)`,
        }}
      >
        {[0, 1, 2].map(row => (
          <span
            key={row}
            className="absolute left-[11%] right-[11%] flex items-center gap-1"
            style={{ top: `${10 + row * 30}%`, height: "20%" }}
          >
            <span
              className="block aspect-square h-[26%] rounded-full"
              style={{
                backgroundColor: row === 0 ? "#34d399" : row === 1 ? colors.messageAction : "#fbbf24",
                opacity: 0.65,
              }}
            />
            <span className="block h-[30%] w-[52%] rounded-xs" style={{ backgroundColor: line }} />
          </span>
        ))}
      </span>
    </span>
  );
}

function ThemeOrb({
  palette,
  mode,
  active,
  label,
  onClick,
}: {
  palette: ThemePalette;
  mode: ResolvedThemeMode;
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={e => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        "relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full p-0.5 transition-transform cursor-pointer",
        active ? "ring-2 ring-[var(--accent)]" : "hover:scale-105 ring-1 ring-[var(--border-strong)]",
      )}
    >
      <span
        aria-hidden
        className="relative block h-full w-full overflow-hidden rounded-full"
        style={{
          backgroundColor: palette.canvas,
          backgroundImage: [
            `radial-gradient(circle at 28% 28%, ${palette.accent} 0%, transparent 65%)`,
            `radial-gradient(circle at 76% 74%, ${palette.messageAction} 0%, transparent 62%)`,
          ].join(", "),
        }}
      />
      <span
        aria-hidden
        className="pointer-events-none absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--surface)] text-[var(--foreground)] shadow-xs"
      >
        {mode === "light" ? <Sun className="h-2.5 w-2.5" /> : <Moon className="h-2.5 w-2.5" />}
      </span>
    </button>
  );
}

function SettingRow({
  title,
  description,
  resetVisible,
  onReset,
  control,
}: {
  title: string;
  description: string;
  resetVisible?: boolean;
  onReset?: () => void;
  control: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="text-[12.5px] font-medium text-[var(--foreground)]">{title}</span>
          {resetVisible && onReset && (
            <button
              type="button"
              onClick={onReset}
              title="恢复默认"
              className="rounded p-0.5 text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
            </button>
          )}
        </div>
        <p className="mt-0.5 text-[11.5px] text-[var(--muted-foreground)]">{description}</p>
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}

export function AppearanceSettingsPanel({
  appearance,
  onChange,
  notificationMode,
  onNotificationModeChange,
}: {
  appearance: AppearanceSettings;
  onChange: (patch: Partial<AppearanceSettings>) => void;
  notificationMode: NotificationMode;
  onNotificationModeChange: (mode: NotificationMode) => void;
}) {
  const resolvedMode = resolveAppearanceMode(appearance.mode);
  const [notifNotice, setNotifNotice] = useState<string | null>(null);
  const [requestingNotif, setRequestingNotif] = useState(false);

  const handleSelectNotifMode = async (next: NotificationMode) => {
    setNotifNotice(null);
    if (hasNotificationSound(next)) unlockNotificationAudio();
    if (hasDesktopNotifications(next)) {
      if (typeof Notification === "undefined") {
        setNotifNotice("当前环境不支持系统通知，可改用「仅提示音」。");
        return;
      }
      if (Notification.permission === "default") {
        setRequestingNotif(true);
        try {
          const perm = await Notification.requestPermission();
          if (perm !== "granted") {
            setNotifNotice("系统通知权限未授予，已保留原设置；可改用「仅提示音」。");
            return;
          }
        } catch {
          setNotifNotice("请求系统通知权限失败，可改用「仅提示音」。");
          return;
        } finally {
          setRequestingNotif(false);
        }
      } else if (Notification.permission === "denied") {
        setNotifNotice("系统通知权限已被系统或浏览器拒绝，请在系统设置中放行或改用「仅提示音」。");
        return;
      }
    }
    onNotificationModeChange(next);
  };

  const isModified =
    appearance.themeId !== DEFAULT_APPEARANCE.themeId ||
    appearance.mode !== DEFAULT_APPEARANCE.mode ||
    appearance.chatWidth !== DEFAULT_APPEARANCE.chatWidth ||
    appearance.contrast !== DEFAULT_APPEARANCE.contrast ||
    appearance.glassOpacity !== DEFAULT_APPEARANCE.glassOpacity ||
    appearance.fontSizeInterface !== DEFAULT_APPEARANCE.fontSizeInterface ||
    appearance.fontSizeCode !== DEFAULT_APPEARANCE.fontSizeCode ||
    appearance.fontFamilySans !== DEFAULT_APPEARANCE.fontFamilySans ||
    appearance.fontFamilyMono !== DEFAULT_APPEARANCE.fontFamilyMono;

  return (
    <div className="space-y-5">
      {/* Header + Mode segmented toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--foreground)]">外观与主题</h3>
          <p className="mt-0.5 text-[12px] text-[var(--muted-foreground)]">
            复用 T3 Code 配色体系与排版控制，所有偏好均保存在本机并即时生效。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-0.5">
            {([
              ["system", "跟随系统", Monitor],
              ["light", "浅色", Sun],
              ["dark", "深色", Moon],
            ] as const).map(([mode, label, Icon]) => (
              <button
                key={mode}
                type="button"
                onClick={() => onChange({ mode: mode as AppearanceMode })}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                  appearance.mode === mode
                    ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-xs"
                    : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>
          {isModified && (
            <Button
              variant="outline"
              size="xs"
              onClick={() => onChange({ ...DEFAULT_APPEARANCE })}
              title="恢复全部默认外观设置"
            >
              <RotateCcw className="h-3 w-3" />
              <span>重置</span>
            </Button>
          )}
        </div>
      </div>

      {/* T3 Code Theme Library Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {BUILT_IN_THEMES.map(spec => {
          const isActive = appearance.themeId === spec.id;
          return (
            <div
              key={spec.id}
              onClick={() => onChange({ themeId: spec.id })}
              className={cn(
                "group cursor-pointer overflow-hidden rounded-xl border bg-[var(--surface)] transition-all",
                isActive
                  ? "border-[var(--accent)] ring-1 ring-[var(--accent)]/60"
                  : "border-[var(--border)] hover:border-[var(--border-strong)]",
              )}
            >
              {/* Split Light/Dark T3 ThemeWireframe preview */}
              <div className="relative h-20 w-full overflow-hidden border-b border-[var(--border)]/60">
                <ThemeWireframePane colors={spec.light} clip="left" />
                <ThemeWireframePane colors={spec.dark} clip="right" />
                {isActive && (
                  <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-sm">
                    <Check className="h-3 w-3" />
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0">
                  <div className="truncate text-[12.5px] font-semibold text-[var(--foreground)]">{spec.label}</div>
                  <div className="truncate text-[10.5px] text-[var(--muted-foreground)]">{spec.subtitle}</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <ThemeOrb
                    palette={spec.light}
                    mode="light"
                    active={isActive && resolvedMode === "light"}
                    label={`使用 ${spec.label} 浅色模式`}
                    onClick={() => onChange({ themeId: spec.id, mode: "light" })}
                  />
                  <ThemeOrb
                    palette={spec.dark}
                    mode="dark"
                    active={isActive && resolvedMode === "dark"}
                    label={`使用 ${spec.label} 深色模式`}
                    onClick={() => onChange({ themeId: spec.id, mode: "dark" })}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Interface section (T3 Code AppearanceSettingsPanel) */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
          界面布局与视觉
        </div>
        <div className="divide-y divide-[var(--border)]/60">
          <SettingRow
            title="对话内容宽度"
            description="控制大屏下消息流与输入框的最大宽度。"
            resetVisible={appearance.chatWidth !== DEFAULT_APPEARANCE.chatWidth}
            onReset={() => onChange({ chatWidth: DEFAULT_APPEARANCE.chatWidth })}
            control={
              <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-0.5">
                {([
                  ["comfortable", "舒适"],
                  ["wide", "宽屏"],
                  ["full", "铺满"],
                ] as const).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => onChange({ chatWidth: val as ChatWidthMode })}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                      appearance.chatWidth === val
                        ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-xs"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          />

          <SettingRow
            title="边框对比度"
            description="增强分割线与卡片边界的清晰度，适合高亮度环境。"
            resetVisible={appearance.contrast !== DEFAULT_APPEARANCE.contrast}
            onReset={() => onChange({ contrast: DEFAULT_APPEARANCE.contrast })}
            control={
              <div className="flex w-48 items-center gap-2.5">
                <output className="w-11 rounded-md bg-[var(--canvas)] px-1.5 py-0.5 text-center font-mono-code text-[11px] text-[var(--foreground)] tabular-nums">
                  {appearance.contrast}%
                </output>
                <input
                  type="range"
                  min={85}
                  max={125}
                  step={5}
                  value={appearance.contrast}
                  onChange={e => onChange({ contrast: Number(e.target.value) })}
                  className="hoa-slider flex-1"
                />
              </div>
            }
          />

          <SettingRow
            title="浮层不透明度"
            description="数值越高，弹窗、右键菜单与下拉浮层越偏实色。"
            resetVisible={appearance.glassOpacity !== DEFAULT_APPEARANCE.glassOpacity}
            onReset={() => onChange({ glassOpacity: DEFAULT_APPEARANCE.glassOpacity })}
            control={
              <div className="flex w-48 items-center gap-2.5">
                <output className="w-11 rounded-md bg-[var(--canvas)] px-1.5 py-0.5 text-center font-mono-code text-[11px] text-[var(--foreground)] tabular-nums">
                  {appearance.glassOpacity}%
                </output>
                <input
                  type="range"
                  min={65}
                  max={100}
                  step={1}
                  value={appearance.glassOpacity}
                  onChange={e => onChange({ glassOpacity: Number(e.target.value) })}
                  className="hoa-slider flex-1"
                />
              </div>
            }
          />
        </div>
      </section>

      {/* Typography section (T3 Code TypographySettings) */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
          字体与排版
        </div>
        <div className="divide-y divide-[var(--border)]/60">
          <SettingRow
            title="界面字体与字号"
            description="作用于侧边栏、消息正文与工具工作日志。"
            resetVisible={
              appearance.fontSizeInterface !== DEFAULT_APPEARANCE.fontSizeInterface ||
              appearance.fontFamilySans !== DEFAULT_APPEARANCE.fontFamilySans
            }
            onReset={() =>
              onChange({
                fontSizeInterface: DEFAULT_APPEARANCE.fontSizeInterface,
                fontFamilySans: DEFAULT_APPEARANCE.fontFamilySans,
              })
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={appearance.fontFamilySans}
                  onChange={e => onChange({ fontFamilySans: e.target.value })}
                  className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[11.5px] text-[var(--foreground)] outline-none"
                >
                  {SANS_FONT_PRESETS.map(p => (
                    <option key={p.label} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <div className="flex w-32 items-center gap-2">
                  <output className="w-10 rounded-md bg-[var(--canvas)] px-1.5 py-0.5 text-center font-mono-code text-[11px] text-[var(--foreground)] tabular-nums">
                    {appearance.fontSizeInterface}px
                  </output>
                  <input
                    type="range"
                    min={12}
                    max={16}
                    step={1}
                    value={appearance.fontSizeInterface}
                    onChange={e => onChange({ fontSizeInterface: Number(e.target.value) })}
                    className="hoa-slider flex-1"
                  />
                </div>
              </div>
            }
          />

          <SettingRow
            title="代码与终端字体"
            description="作用于代码块、文件预览、命令输出与寄存器/内存视图。"
            resetVisible={
              appearance.fontSizeCode !== DEFAULT_APPEARANCE.fontSizeCode ||
              appearance.fontFamilyMono !== DEFAULT_APPEARANCE.fontFamilyMono
            }
            onReset={() =>
              onChange({
                fontSizeCode: DEFAULT_APPEARANCE.fontSizeCode,
                fontFamilyMono: DEFAULT_APPEARANCE.fontFamilyMono,
              })
            }
            control={
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={appearance.fontFamilyMono}
                  onChange={e => onChange({ fontFamilyMono: e.target.value })}
                  className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[11.5px] text-[var(--foreground)] outline-none"
                >
                  {MONO_FONT_PRESETS.map(p => (
                    <option key={p.label} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <div className="flex w-32 items-center gap-2">
                  <output className="w-10 rounded-md bg-[var(--canvas)] px-1.5 py-0.5 text-center font-mono-code text-[11px] text-[var(--foreground)] tabular-nums">
                    {appearance.fontSizeCode}px
                  </output>
                  <input
                    type="range"
                    min={11}
                    max={15}
                    step={1}
                    value={appearance.fontSizeCode}
                    onChange={e => onChange({ fontSizeCode: Number(e.target.value) })}
                    className="hoa-slider flex-1"
                  />
                </div>
              </div>
            }
          />
        </div>

        {/* Live Typography & Palette Preview */}
        <div className="mt-3 rounded-lg border border-[var(--border)] bg-[var(--code-bg)] px-3 py-2 font-mono-code text-[length:var(--font-size-code,12px)] text-[var(--foreground)]/90">
          <div className="text-[var(--muted-foreground)]">$ checksec --file=./pwn && python3 exp.py</div>
          <div className="mt-0.5">
            <span className="text-emerald-400">[+]</span> libc_base = 0x7f1a4c200000 · pop_rdi = 0x4012b3
          </div>
        </div>
      </section>

      {/* Background Notifications & Sound (ported from T3 Code NotificationSettings) */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
          <Bell className="h-3.5 w-3.5" />
          <span>多会话后台提醒</span>
        </div>
        <SettingRow
          title="完成与审批通知"
          description={
            notifNotice ??
            "当后台会话或失焦窗口完成运行、出现异常或需要审批时发出提醒，并在任务栏/标签页显示角标。"
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={notificationMode}
                disabled={requestingNotif}
                onChange={e => void handleSelectNotifMode(e.target.value as NotificationMode)}
                className="h-7 rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[11.5px] text-[var(--foreground)] outline-none"
              >
                {NOTIFICATION_MODE_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  unlockNotificationAudio();
                  playNotificationCue("completion");
                }}
                title="试听完成提示音"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span>试听</span>
              </Button>
            </div>
          }
        />
      </section>
    </div>
  );
}
