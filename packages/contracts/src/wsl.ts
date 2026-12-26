export interface WslDistro {
  name: string;
  isDefault: boolean;
  state: string;
  version: 1 | 2;
}

export interface WslState {
  enabled: boolean;
  distro: string | null;
  available: boolean;
  wslOnly: boolean;
  distros: WslDistro[];
  preflightError: string | null;
}

export interface LocalEnvironmentBootstrap {
  id: string;
  label: string;
  kind: "local" | "wsl";
  runningDistro: string | null;
  httpBaseUrl: string;
  wsBaseUrl: string;
  bootstrapToken: string | null;
  ready: boolean;
}

export interface WslPathTranslationRequest {
  backendId: string;
  path: string;
}

export interface DesktopNotificationBadgeRequest {
  count: number;
  dataUrl: string | null;
}

export interface DesktopRevealPathRequest {
  path: string;
  /** When true, open the directory itself in Explorer rather than selecting it in its parent. */
  openDirectory?: boolean;
}

export interface DesktopOpenPathRequest {
  path: string;
}

export interface DesktopBridgeApi {
  getWslState(): Promise<WslState>;
  setWslBackendEnabled(enabled: boolean): Promise<WslState>;
  setWslDistro(distro: string | null): Promise<WslState>;
  setWslOnly(wslOnly: boolean): Promise<WslState>;
  pickFolder(defaultPath?: string): Promise<string | null>;
  toLocalBackendPath(req: WslPathTranslationRequest): Promise<string | null>;
  getLocalEnvironmentBootstraps(): LocalEnvironmentBootstrap[];
  setNotificationBadge?(req: DesktopNotificationBadgeRequest): Promise<void>;
  focusWindow?(): Promise<void>;
  requestWindowClose?(): Promise<void>;
  setActiveRunningCount?(count: number): Promise<void>;
  revealInExplorer?(req: DesktopRevealPathRequest): Promise<void>;
  openPathInOs?(req: DesktopOpenPathRequest): Promise<void>;
  openExternal?(url: string): Promise<void>;
}
