/*
 * Theme palettes and appearance settings adapted from T3 Code
 * (https://github.com/pingdotgg/t3code, MIT License, Copyright (c) 2026 T3 Tools Inc.)
 */

export type ThemeId = "default" | "t3-chat" | "grove" | "ocean" | "ember" | "iris";
export type AppearanceMode = "system" | "light" | "dark";
export type ResolvedThemeMode = "light" | "dark";
export type ChatWidthMode = "comfortable" | "wide" | "full";

export interface ThemePalette {
  canvas: string;
  chrome: string;
  surface: string;
  surfaceRaised: string;
  surfaceOverlay: string;
  sidebar: string;
  sidebarForeground: string;
  sidebarMuted: string;
  sidebarRowHover: string;
  sidebarRowActive: string;
  sidebarBorder: string;
  border: string;
  borderStrong: string;
  inputBg: string;
  foreground: string;
  mutedForeground: string;
  accent: string;
  accentHover: string;
  accentForeground: string;
  accentSurface: string;
  messageSurface: string;
  messageAction: string;
  codeBg: string;
  terminalBg: string;
  terminalFg: string;
}

export interface BuiltInThemeSpec {
  id: ThemeId;
  label: string;
  subtitle: string;
  light: ThemePalette;
  dark: ThemePalette;
}

export interface AppearanceSettings {
  themeId: ThemeId;
  mode: AppearanceMode;
  chatWidth: ChatWidthMode;
  contrast: number; // 85..125, default 100
  glassOpacity: number; // 65..100, default 92
  fontSizeInterface: number; // 12..16, default 13
  fontSizeCode: number; // 11..15, default 12
  fontFamilySans: string; // "" = system default
  fontFamilyMono: string; // "" = system default
}

export const DEFAULT_APPEARANCE: AppearanceSettings = {
  themeId: "default",
  mode: "dark",
  chatWidth: "comfortable",
  contrast: 100,
  glassOpacity: 92,
  fontSizeInterface: 13,
  fontSizeCode: 12,
  fontFamilySans: "",
  fontFamilyMono: "",
};

export const APPEARANCE_STORAGE_KEY = "hoa-appearance:v1";

export const SANS_FONT_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "系统默认", value: "" },
  { label: "Inter", value: '"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei UI", sans-serif' },
  { label: "PingFang / 微软雅黑", value: '"PingFang SC", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif' },
  { label: "Segoe UI", value: '"Segoe UI", system-ui, "Microsoft YaHei UI", sans-serif' },
];

export const MONO_FONT_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "系统等宽默认", value: "" },
  { label: "Cascadia Code", value: '"Cascadia Code", "Cascadia Mono", ui-monospace, Consolas, monospace' },
  { label: "JetBrains Mono", value: '"JetBrains Mono", ui-monospace, Consolas, monospace' },
  { label: "Fira Code", value: '"Fira Code", ui-monospace, Consolas, monospace' },
  { label: "SF Mono / Menlo", value: '"SF Mono", Menlo, ui-monospace, monospace' },
];

export const BUILT_IN_THEMES: ReadonlyArray<BuiltInThemeSpec> = [
  {
    id: "default",
    label: "T3 Obsidian",
    subtitle: "默认纯粹黑白与电光蓝",
    light: {
      canvas: "#fcfcfc",
      chrome: "#fcfcfc",
      surface: "#ffffff",
      surfaceRaised: "#f7f7f8",
      surfaceOverlay: "#ffffff",
      sidebar: "#f6f6f7",
      sidebarForeground: "#18181b",
      sidebarMuted: "#71717b",
      sidebarRowHover: "#ececef",
      sidebarRowActive: "#e4e4e7",
      sidebarBorder: "#e4e4e7",
      border: "#e4e4e7",
      borderStrong: "#d4d4d8",
      inputBg: "#f4f4f5",
      foreground: "#18181b",
      mutedForeground: "#71717b",
      accent: "#1b4ed8",
      accentHover: "#3160db",
      accentForeground: "#ffffff",
      accentSurface: "#f4f4f5",
      messageSurface: "#f4f4f5",
      messageAction: "#1b4ed8",
      codeBg: "#f4f4f5",
      terminalBg: "#fcfcfc",
      terminalFg: "#27272a",
    },
    dark: {
      canvas: "#0a0a0a",
      chrome: "#0a0a0a",
      surface: "#111111",
      surfaceRaised: "#161618",
      surfaceOverlay: "#141416",
      sidebar: "#000000",
      sidebarForeground: "#f1f3f7",
      sidebarMuted: "#8a8a93",
      sidebarRowHover: "#131315",
      sidebarRowActive: "#1a1b1e",
      sidebarBorder: "#17171a",
      border: "#1d1d21",
      borderStrong: "#2a2a30",
      inputBg: "#18181b",
      foreground: "#f5f5f5",
      mutedForeground: "#8c8c94",
      accent: "#346bf1",
      accentHover: "#3d75ff",
      accentForeground: "#ffffff",
      accentSurface: "#141414",
      messageSurface: "#161618",
      messageAction: "#346bf1",
      codeBg: "#111113",
      terminalBg: "#0a0a0a",
      terminalFg: "#f5f5f5",
    },
  },
  {
    id: "t3-chat",
    label: "T3 Chat",
    subtitle: "标志性梅紫玫瑰配色",
    light: {
      canvas: "oklch(0.982 0.010 325.65)",
      chrome: "oklch(0.982 0.010 325.65)",
      surface: "oklch(0.972 0.013 321.89)",
      surfaceRaised: "oklch(0.988 0.005 325.61)",
      surfaceOverlay: "oklch(1 0 0)",
      sidebar: "oklch(0.929 0.031 322.59)",
      sidebarForeground: "oklch(0.326 0.116 325.04)",
      sidebarMuted: "oklch(0.495 0.150 354.54)",
      sidebarRowHover: "oklch(0.960 0.016 325)",
      sidebarRowActive: "oklch(0.980 0.008 325)",
      sidebarBorder: "oklch(0.895 0.024 328)",
      border: "oklch(0.915 0.022 328.10)",
      borderStrong: "oklch(0.852 0.056 336.60)",
      inputBg: "oklch(0.945 0.022 325)",
      foreground: "oklch(0.326 0.116 325.04)",
      mutedForeground: "oklch(0.495 0.130 345)",
      accent: "oklch(0.592 0.218 0.58)",
      accentHover: "oklch(0.539 0.198 0.31)",
      accentForeground: "#ffffff",
      accentSurface: "oklch(0.940 0.024 321.66)",
      messageSurface: "oklch(0.927 0.038 332.60)",
      messageAction: "oklch(0.592 0.218 0.58)",
      codeBg: "oklch(0.954 0.020 315.67)",
      terminalBg: "oklch(0.982 0.010 325.65)",
      terminalFg: "oklch(0.326 0.116 325.04)",
    },
    dark: {
      canvas: "oklch(0.228 0.020 307.47)",
      chrome: "oklch(0.228 0.020 307.47)",
      surface: "oklch(0.267 0.020 311.80)",
      surfaceRaised: "oklch(0.290 0.022 309.53)",
      surfaceOverlay: "oklch(0.185 0.016 325)",
      sidebar: "oklch(0.186 0.019 322.16)",
      sidebarForeground: "oklch(0.967 0.004 286.38)",
      sidebarMuted: "oklch(0.760 0.030 335)",
      sidebarRowHover: "oklch(0.234 0.026 338.20)",
      sidebarRowActive: "oklch(0.285 0.032 330)",
      sidebarBorder: "oklch(0.285 0.026 335)",
      border: "oklch(0.295 0.020 310)",
      borderStrong: "oklch(0.365 0.032 325)",
      inputBg: "oklch(0.245 0.025 320)",
      foreground: "oklch(0.981 0.004 301.43)",
      mutedForeground: "oklch(0.760 0.028 330)",
      accent: "oklch(0.560 0.200 3.5)",
      accentHover: "oklch(0.615 0.210 3.0)",
      accentForeground: "#ffffff",
      accentSurface: "oklch(0.340 0.045 315)",
      messageSurface: "oklch(0.285 0.026 310)",
      messageAction: "oklch(0.560 0.200 3.5)",
      codeBg: "oklch(0.205 0.018 309)",
      terminalBg: "oklch(0.195 0.018 310)",
      terminalFg: "oklch(0.970 0.004 301)",
    },
  },
  {
    id: "grove",
    label: "Grove",
    subtitle: "森林松绿与暖琥珀",
    light: {
      canvas: "oklch(0.972 0.005 157.15)",
      chrome: "oklch(0.972 0.005 157.15)",
      surface: "oklch(0.985 0.004 157)",
      surfaceRaised: "oklch(0.949 0.004 159.00)",
      surfaceOverlay: "oklch(0.990 0.003 160)",
      sidebar: "oklch(0.936 0.015 163.55)",
      sidebarForeground: "oklch(0.222 0.035 160)",
      sidebarMuted: "oklch(0.516 0.012 165)",
      sidebarRowHover: "oklch(0.895 0.025 165)",
      sidebarRowActive: "oklch(0.860 0.034 165)",
      sidebarBorder: "oklch(0.865 0.013 167)",
      border: "oklch(0.875 0.013 167)",
      borderStrong: "oklch(0.820 0.018 168)",
      inputBg: "oklch(0.945 0.012 163)",
      foreground: "oklch(0.222 0.035 160)",
      mutedForeground: "oklch(0.520 0.015 165)",
      accent: "oklch(0.523 0.112 158.09)",
      accentHover: "oklch(0.470 0.108 158)",
      accentForeground: "#ffffff",
      accentSurface: "oklch(0.909 0.022 164.61)",
      messageSurface: "oklch(0.905 0.022 164.93)",
      messageAction: "oklch(0.535 0.106 77.55)",
      codeBg: "oklch(0.950 0.006 158)",
      terminalBg: "oklch(0.972 0.005 157.15)",
      terminalFg: "oklch(0.222 0.035 160)",
    },
    dark: {
      canvas: "oklch(0.210 0.020 162.75)",
      chrome: "oklch(0.210 0.020 162.75)",
      surface: "oklch(0.250 0.022 162.75)",
      surfaceRaised: "oklch(0.295 0.022 164)",
      surfaceOverlay: "oklch(0.235 0.020 164)",
      sidebar: "oklch(0.175 0.022 161)",
      sidebarForeground: "oklch(0.975 0.008 160)",
      sidebarMuted: "oklch(0.690 0.012 172)",
      sidebarRowHover: "oklch(0.245 0.030 160)",
      sidebarRowActive: "oklch(0.300 0.042 159)",
      sidebarBorder: "oklch(0.285 0.024 162)",
      border: "oklch(0.310 0.028 161)",
      borderStrong: "oklch(0.390 0.036 161)",
      inputBg: "oklch(0.230 0.024 161)",
      foreground: "oklch(0.980 0.008 160)",
      mutedForeground: "oklch(0.700 0.012 172)",
      accent: "oklch(0.700 0.130 157.32)",
      accentHover: "oklch(0.760 0.135 157)",
      accentForeground: "oklch(0.180 0.025 160)",
      accentSurface: "oklch(0.320 0.045 159)",
      messageSurface: "oklch(0.290 0.034 160)",
      messageAction: "oklch(0.760 0.125 83.30)",
      codeBg: "oklch(0.195 0.018 163)",
      terminalBg: "oklch(0.185 0.018 163)",
      terminalFg: "oklch(0.975 0.008 160)",
    },
  },
  {
    id: "ocean",
    label: "Ocean",
    subtitle: "深海湛蓝与冰青",
    light: {
      canvas: "oklch(0.974 0.003 241.60)",
      chrome: "oklch(0.974 0.003 241.60)",
      surface: "oklch(0.990 0.003 242)",
      surfaceRaised: "oklch(0.951 0.004 252)",
      surfaceOverlay: "#ffffff",
      sidebar: "oklch(0.939 0.012 241.73)",
      sidebarForeground: "oklch(0.222 0.030 250)",
      sidebarMuted: "oklch(0.517 0.018 255)",
      sidebarRowHover: "oklch(0.895 0.022 242)",
      sidebarRowActive: "oklch(0.860 0.032 242)",
      sidebarBorder: "oklch(0.865 0.012 252)",
      border: "oklch(0.875 0.014 252)",
      borderStrong: "oklch(0.825 0.018 252)",
      inputBg: "oklch(0.948 0.010 242)",
      foreground: "oklch(0.222 0.030 250)",
      mutedForeground: "oklch(0.525 0.018 255)",
      accent: "oklch(0.537 0.120 247.01)",
      accentHover: "oklch(0.485 0.115 247)",
      accentForeground: "#ffffff",
      accentSurface: "oklch(0.913 0.019 241.84)",
      messageSurface: "oklch(0.905 0.022 242)",
      messageAction: "oklch(0.494 0.082 201.58)",
      codeBg: "oklch(0.952 0.005 250)",
      terminalBg: "oklch(0.974 0.003 241.60)",
      terminalFg: "oklch(0.222 0.030 250)",
    },
    dark: {
      canvas: "oklch(0.205 0.024 250.57)",
      chrome: "oklch(0.205 0.024 250.57)",
      surface: "oklch(0.245 0.026 250.57)",
      surfaceRaised: "oklch(0.288 0.024 252)",
      surfaceOverlay: "oklch(0.230 0.024 252)",
      sidebar: "oklch(0.172 0.025 248)",
      sidebarForeground: "oklch(0.975 0.006 250)",
      sidebarMuted: "oklch(0.680 0.016 260)",
      sidebarRowHover: "oklch(0.240 0.034 246)",
      sidebarRowActive: "oklch(0.295 0.044 244)",
      sidebarBorder: "oklch(0.280 0.026 248)",
      border: "oklch(0.305 0.030 246)",
      borderStrong: "oklch(0.385 0.038 245)",
      inputBg: "oklch(0.228 0.026 248)",
      foreground: "oklch(0.980 0.006 250)",
      mutedForeground: "oklch(0.690 0.016 260)",
      accent: "oklch(0.680 0.130 241.55)",
      accentHover: "oklch(0.740 0.125 241)",
      accentForeground: "oklch(0.170 0.025 250)",
      accentSurface: "oklch(0.315 0.045 244)",
      messageSurface: "oklch(0.285 0.036 245)",
      messageAction: "oklch(0.740 0.115 200)",
      codeBg: "oklch(0.188 0.022 251)",
      terminalBg: "oklch(0.180 0.022 251)",
      terminalFg: "oklch(0.975 0.006 250)",
    },
  },
  {
    id: "ember",
    label: "Ember",
    subtitle: "熔岩陶红与暖焦糖",
    light: {
      canvas: "oklch(0.977 0.003 60.73)",
      chrome: "oklch(0.977 0.003 60.73)",
      surface: "oklch(0.990 0.003 55)",
      surfaceRaised: "oklch(0.953 0.004 45)",
      surfaceOverlay: "#ffffff",
      sidebar: "oklch(0.942 0.012 50.79)",
      sidebarForeground: "oklch(0.222 0.030 40)",
      sidebarMuted: "oklch(0.520 0.018 40)",
      sidebarRowHover: "oklch(0.898 0.022 49)",
      sidebarRowActive: "oklch(0.865 0.032 48)",
      sidebarBorder: "oklch(0.868 0.012 38)",
      border: "oklch(0.878 0.014 40)",
      borderStrong: "oklch(0.828 0.018 39)",
      inputBg: "oklch(0.950 0.010 50)",
      foreground: "oklch(0.222 0.030 40)",
      mutedForeground: "oklch(0.525 0.018 40)",
      accent: "oklch(0.553 0.129 44.66)",
      accentHover: "oklch(0.500 0.125 44)",
      accentForeground: "#ffffff",
      accentSurface: "oklch(0.917 0.018 49.60)",
      messageSurface: "oklch(0.905 0.022 49)",
      messageAction: "oklch(0.516 0.162 24.82)",
      codeBg: "oklch(0.955 0.005 48)",
      terminalBg: "oklch(0.977 0.003 60.73)",
      terminalFg: "oklch(0.222 0.030 40)",
    },
    dark: {
      canvas: "oklch(0.208 0.019 42.04)",
      chrome: "oklch(0.208 0.019 42.04)",
      surface: "oklch(0.248 0.020 42.04)",
      surfaceRaised: "oklch(0.292 0.019 40)",
      surfaceOverlay: "oklch(0.232 0.018 40)",
      sidebar: "oklch(0.175 0.020 44)",
      sidebarForeground: "oklch(0.975 0.006 45)",
      sidebarMuted: "oklch(0.685 0.014 32)",
      sidebarRowHover: "oklch(0.245 0.028 46)",
      sidebarRowActive: "oklch(0.298 0.038 48)",
      sidebarBorder: "oklch(0.282 0.022 44)",
      border: "oklch(0.308 0.028 46)",
      borderStrong: "oklch(0.388 0.036 47)",
      inputBg: "oklch(0.230 0.022 45)",
      foreground: "oklch(0.980 0.006 45)",
      mutedForeground: "oklch(0.695 0.014 32)",
      accent: "oklch(0.710 0.135 50)",
      accentHover: "oklch(0.765 0.130 52)",
      accentForeground: "oklch(0.175 0.020 40)",
      accentSurface: "oklch(0.320 0.044 48)",
      messageSurface: "oklch(0.288 0.034 48)",
      messageAction: "oklch(0.720 0.145 29.43)",
      codeBg: "oklch(0.190 0.017 41)",
      terminalBg: "oklch(0.182 0.017 41)",
      terminalFg: "oklch(0.975 0.006 45)",
    },
  },
  {
    id: "iris",
    label: "Iris",
    subtitle: "鸢尾靛紫与洋红",
    light: {
      canvas: "oklch(0.977 0.004 303.23)",
      chrome: "oklch(0.977 0.004 303.23)",
      surface: "oklch(0.990 0.003 303)",
      surfaceRaised: "oklch(0.953 0.005 307.68)",
      surfaceOverlay: "#ffffff",
      sidebar: "oklch(0.941 0.015 300.47)",
      sidebarForeground: "oklch(0.222 0.035 305)",
      sidebarMuted: "oklch(0.518 0.022 310)",
      sidebarRowHover: "oklch(0.896 0.028 300)",
      sidebarRowActive: "oklch(0.862 0.038 299)",
      sidebarBorder: "oklch(0.865 0.016 305)",
      border: "oklch(0.875 0.018 304)",
      borderStrong: "oklch(0.828 0.024 304)",
      inputBg: "oklch(0.950 0.012 301)",
      foreground: "oklch(0.222 0.035 305)",
      mutedForeground: "oklch(0.525 0.022 310)",
      accent: "oklch(0.525 0.154 294.18)",
      accentHover: "oklch(0.475 0.150 294)",
      accentForeground: "#ffffff",
      accentSurface: "oklch(0.915 0.023 299.99)",
      messageSurface: "oklch(0.902 0.026 300)",
      messageAction: "oklch(0.516 0.185 340.78)",
      codeBg: "oklch(0.955 0.006 306)",
      terminalBg: "oklch(0.977 0.004 303.23)",
      terminalFg: "oklch(0.222 0.035 305)",
    },
    dark: {
      canvas: "oklch(0.195 0.028 293.74)",
      chrome: "oklch(0.195 0.028 293.74)",
      surface: "oklch(0.235 0.030 293.74)",
      surfaceRaised: "oklch(0.280 0.028 295)",
      surfaceOverlay: "oklch(0.220 0.026 296)",
      sidebar: "oklch(0.165 0.028 294)",
      sidebarForeground: "oklch(0.975 0.008 300)",
      sidebarMuted: "oklch(0.680 0.020 302)",
      sidebarRowHover: "oklch(0.235 0.042 294)",
      sidebarRowActive: "oklch(0.290 0.056 294)",
      sidebarBorder: "oklch(0.278 0.034 295)",
      border: "oklch(0.305 0.040 295)",
      borderStrong: "oklch(0.388 0.052 295)",
      inputBg: "oklch(0.220 0.032 294)",
      foreground: "oklch(0.980 0.008 300)",
      mutedForeground: "oklch(0.690 0.020 302)",
      accent: "oklch(0.672 0.169 293.93)",
      accentHover: "oklch(0.725 0.160 294)",
      accentForeground: "oklch(0.175 0.028 295)",
      accentSurface: "oklch(0.310 0.060 294)",
      messageSurface: "oklch(0.280 0.050 294)",
      messageAction: "oklch(0.750 0.140 337.62)",
      codeBg: "oklch(0.180 0.025 295)",
      terminalBg: "oklch(0.172 0.025 295)",
      terminalFg: "oklch(0.975 0.008 300)",
    },
  },
];

export function getThemeSpec(id: ThemeId): BuiltInThemeSpec {
  return BUILT_IN_THEMES.find(t => t.id === id) ?? BUILT_IN_THEMES[0]!;
}

export function resolveAppearanceMode(mode: AppearanceMode): ResolvedThemeMode {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
}

export function loadAppearanceSettings(): AppearanceSettings {
  try {
    const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
    if (!raw) {
      // Migrate legacy light/dark toggle cleanly
      const legacy = localStorage.getItem("hoa-theme");
      if (legacy === "light" || legacy === "dark") {
        return { ...DEFAULT_APPEARANCE, mode: legacy };
      }
      return DEFAULT_APPEARANCE;
    }
    const parsed = JSON.parse(raw) as Partial<AppearanceSettings>;
    const validTheme = BUILT_IN_THEMES.some(t => t.id === parsed.themeId) ? parsed.themeId! : DEFAULT_APPEARANCE.themeId;
    const validMode: AppearanceMode =
      parsed.mode === "light" || parsed.mode === "dark" || parsed.mode === "system"
        ? parsed.mode
        : DEFAULT_APPEARANCE.mode;
    const validWidth: ChatWidthMode =
      parsed.chatWidth === "comfortable" || parsed.chatWidth === "wide" || parsed.chatWidth === "full"
        ? parsed.chatWidth
        : DEFAULT_APPEARANCE.chatWidth;
    const clamp = (v: unknown, min: number, max: number, fb: number) =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fb;
    return {
      themeId: validTheme,
      mode: validMode,
      chatWidth: validWidth,
      contrast: clamp(parsed.contrast, 85, 125, DEFAULT_APPEARANCE.contrast),
      glassOpacity: clamp(parsed.glassOpacity, 65, 100, DEFAULT_APPEARANCE.glassOpacity),
      fontSizeInterface: clamp(parsed.fontSizeInterface, 12, 16, DEFAULT_APPEARANCE.fontSizeInterface),
      fontSizeCode: clamp(parsed.fontSizeCode, 11, 15, DEFAULT_APPEARANCE.fontSizeCode),
      fontFamilySans: typeof parsed.fontFamilySans === "string" ? parsed.fontFamilySans : "",
      fontFamilyMono: typeof parsed.fontFamilyMono === "string" ? parsed.fontFamilyMono : "",
    };
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function saveAppearanceSettings(settings: AppearanceSettings): void {
  try {
    localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(settings));
    localStorage.setItem("hoa-theme", resolveAppearanceMode(settings.mode));
  } catch {
    // ignore storage errors
  }
}

export function applyAppearanceToDocument(settings: AppearanceSettings): ResolvedThemeMode {
  const resolved = resolveAppearanceMode(settings.mode);
  const spec = getThemeSpec(settings.themeId);
  const p = resolved === "light" ? spec.light : spec.dark;
  const root = document.documentElement;

  root.classList.toggle("dark", resolved === "dark");
  root.dataset.themeId = settings.themeId;

  const contrastDelta = settings.contrast - 100;
  const borderValue =
    contrastDelta > 0
      ? `color-mix(in oklab, ${p.border} ${100 - Math.min(35, Math.round(contrastDelta * 0.9))}%, ${p.foreground} ${Math.min(35, Math.round(contrastDelta * 0.9))}%)`
      : contrastDelta < 0
        ? `color-mix(in oklab, ${p.border} ${100 - Math.min(45, Math.round(-contrastDelta * 2.2))}%, ${p.canvas} ${Math.min(45, Math.round(-contrastDelta * 2.2))}%)`
        : p.border;
  const borderStrongValue =
    contrastDelta > 0
      ? `color-mix(in oklab, ${p.borderStrong} ${100 - Math.min(35, Math.round(contrastDelta * 0.9))}%, ${p.foreground} ${Math.min(35, Math.round(contrastDelta * 0.9))}%)`
      : contrastDelta < 0
        ? `color-mix(in oklab, ${p.borderStrong} ${100 - Math.min(45, Math.round(-contrastDelta * 2.2))}%, ${p.canvas} ${Math.min(45, Math.round(-contrastDelta * 2.2))}%)`
        : p.borderStrong;

  const vars: Record<string, string> = {
    "--canvas": p.canvas,
    "--chrome": p.chrome,
    "--surface": p.surface,
    "--surface-raised": p.surfaceRaised,
    "--surface-overlay": p.surfaceOverlay,
    "--sidebar": p.sidebar,
    "--sidebar-foreground": p.sidebarForeground,
    "--sidebar-muted": p.sidebarMuted,
    "--sidebar-row-hover": p.sidebarRowHover,
    "--sidebar-row-active": p.sidebarRowActive,
    "--sidebar-border": p.sidebarBorder,
    "--border": borderValue,
    "--border-strong": borderStrongValue,
    "--input-bg": p.inputBg,
    "--foreground": p.foreground,
    "--muted-foreground": p.mutedForeground,
    "--accent": p.accent,
    "--accent-hover": p.accentHover,
    "--accent-foreground": p.accentForeground,
    "--message-surface": p.messageSurface,
    "--code-bg": p.codeBg,
    "--terminal-bg": p.terminalBg,
    "--terminal-fg": p.terminalFg,
    "--glass-opacity": `${settings.glassOpacity}%`,
    "--chat-content-max-width":
      settings.chatWidth === "full" ? "100%" : settings.chatWidth === "wide" ? "980px" : "780px",
    "--font-size-ui": `${settings.fontSizeInterface}px`,
    "--font-size-code": `${settings.fontSizeCode}px`,
    "--font-sans-active":
      settings.fontFamilySans.trim() ||
      '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", "PingFang SC", "Microsoft YaHei UI", system-ui, sans-serif',
    "--font-mono-active":
      settings.fontFamilyMono.trim() ||
      'ui-monospace, "SF Mono", "Cascadia Code", "JetBrains Mono", Menlo, Consolas, monospace',
  };

  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }
  return resolved;
}
