export type NotificationMode = "off" | "sound" | "notifications" | "notifications-and-sound";

export const NOTIFICATION_MODE_OPTIONS: ReadonlyArray<{
  value: NotificationMode;
  label: string;
  description: string;
}> = [
  { value: "off", label: "关闭", description: "不播放提示音，也不发送系统通知" },
  { value: "sound", label: "仅提示音", description: "后台会话完成、报错或待审批时播放柔和提示音" },
  { value: "notifications", label: "仅系统通知", description: "发送桌面通知并显示任务栏角标" },
  { value: "notifications-and-sound", label: "通知 + 提示音", description: "同时启用桌面通知、角标与轻提示音" },
];

const STORAGE_KEY = "hoa-notification-mode:v1";

export function loadNotificationMode(): NotificationMode {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === "off" || raw === "sound" || raw === "notifications" || raw === "notifications-and-sound") {
      return raw;
    }
  } catch {
    // Ignore storage access failures.
  }
  return "sound";
}

export function saveNotificationMode(mode: NotificationMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota errors.
  }
}

export function hasNotificationSound(mode: NotificationMode): boolean {
  return mode === "sound" || mode === "notifications-and-sound";
}

export function hasDesktopNotifications(mode: NotificationMode): boolean {
  return mode === "notifications" || mode === "notifications-and-sound";
}

// Ported from T3 Code: Windows drops Toast notifications whose tag exceeds ~64 chars,
// so hash workspace+session keys into a compact 16-hex FNV-1a tag.
const TAG_HASH_OFFSET_BASIS = 0xcbf29ce484222325n;
const TAG_HASH_PRIME = 0x100000001b3n;
const TAG_HASH_MASK = 0xffffffffffffffffn;

export function sessionNotificationTag(workspaceId: string, sessionId: string): string {
  const key = `${workspaceId}:${sessionId}`;
  let hash = TAG_HASH_OFFSET_BASIS;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= BigInt(key.charCodeAt(i));
    hash = (hash * TAG_HASH_PRIME) & TAG_HASH_MASK;
  }
  return hash.toString(16).padStart(16, "0");
}

let audioCtx: AudioContext | undefined;
const lastPlayedAt = new Map<"completion" | "attention", number>();

export function unlockNotificationAudio(): void {
  if (typeof AudioContext === "undefined") return;
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => undefined);
    }
  } catch {
    // AudioContext may be blocked by browser policy.
  }
}

export function playNotificationCue(kind: "completion" | "attention"): void {
  const nowMs = Date.now();
  const prev = lastPlayedAt.get(kind) ?? 0;
  if (nowMs - prev < 1_200) return;
  lastPlayedAt.set(kind, nowMs);

  if (typeof AudioContext === "undefined") return;
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === "suspended") {
      void audioCtx.resume().catch(() => undefined);
    }
    if (audioCtx.state !== "running") return;

    const ctx = audioCtx;
    const start = ctx.currentTime + 0.01;
    const notes = kind === "completion"
      ? [
          { freq: 587.33, offset: 0, duration: 0.11, gain: 0.045 },
          { freq: 880.0, offset: 0.095, duration: 0.16, gain: 0.04 },
        ]
      : [
          { freq: 523.25, offset: 0, duration: 0.1, gain: 0.05 },
          { freq: 440.0, offset: 0.11, duration: 0.15, gain: 0.05 },
        ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(note.freq, start + note.offset);
      gain.gain.setValueAtTime(0.0001, start + note.offset);
      gain.gain.exponentialRampToValueAtTime(note.gain, start + note.offset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.offset + note.duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start + note.offset);
      osc.stop(start + note.offset + note.duration + 0.02);
    }
  } catch {
    // Ignore audio playback errors.
  }
}

let originalFavicon: HTMLLinkElement | undefined;
let badgeFavicon: HTMLLinkElement | undefined;

export function updateNotificationBadge(count: number): void {
  const safeCount = Math.max(0, Math.floor(count));
  let dataUrl: string | null = null;
  if (safeCount > 0 && typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#e5484d";
      ctx.beginPath();
      ctx.arc(32, 32, 28, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${safeCount > 9 ? 28 : 38}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(safeCount > 9 ? "9+" : String(safeCount), 32, 34);
      dataUrl = canvas.toDataURL("image/png");
    }
  }

  const desktop = window.hoaDesktop;
  if (desktop?.setNotificationBadge) {
    void desktop.setNotificationBadge({ count: safeCount, dataUrl }).catch(() => undefined);
    return;
  }

  if (typeof document === "undefined") return;
  if (dataUrl) {
    if (!badgeFavicon) {
      originalFavicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? undefined;
      badgeFavicon = document.createElement("link");
      badgeFavicon.rel = "icon";
      badgeFavicon.type = "image/png";
      badgeFavicon.sizes.value = "64x64";
      originalFavicon?.remove();
      document.head.append(badgeFavicon);
    }
    badgeFavicon.href = dataUrl;
  } else if (badgeFavicon) {
    badgeFavicon.remove();
    badgeFavicon = undefined;
    if (originalFavicon) document.head.append(originalFavicon);
    originalFavicon = undefined;
  }
}

export function showSessionDesktopNotification(input: {
  title: string;
  body: string;
  workspaceId: string;
  sessionId: string;
  onClick: () => void;
}): void {
  if (typeof Notification === "undefined") return;
  if (Notification.permission !== "granted") return;
  try {
    const notification = new Notification(input.title, {
      body: input.body,
      tag: sessionNotificationTag(input.workspaceId, input.sessionId),
      silent: true,
    });
    notification.onclick = () => {
      void window.hoaDesktop?.focusWindow?.().catch(() => undefined);
      window.focus();
      input.onClick();
      notification.close();
    };
  } catch {
    // Ignore unsupported notification environments.
  }
}
