import {
  DesktopLaunchEnvironmentSelectionSchema,
  DesktopLaunchEnvironmentStateSchema,
  DesktopWslStateSchema,
  type DesktopLaunchEnvironmentMode,
  type DesktopLaunchEnvironmentState,
  type DesktopWslState,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopLifecycle from "../../app/DesktopLifecycle.ts";
import * as DesktopState from "../../app/DesktopState.ts";
import * as DesktopBackendPool from "../../backend/DesktopBackendPool.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as DesktopWslBackend from "../../wsl/DesktopWslBackend.ts";
import * as DesktopWslEnvironment from "../../wsl/DesktopWslEnvironment.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";

const configuredModeFromSettings = (
  settings: DesktopAppSettings.DesktopSettings,
): DesktopLaunchEnvironmentMode =>
  !settings.wslBackendEnabled ? "windows" : settings.wslOnly ? "wsl-only" : "windows-and-wsl";

const readWslState: Effect.Effect<
  DesktopWslState,
  never,
  | DesktopAppSettings.DesktopAppSettings
  | DesktopWslEnvironment.DesktopWslEnvironment
  | DesktopWslBackend.DesktopWslBackend
> = Effect.gen(function* () {
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const wslEnvironment = yield* DesktopWslEnvironment.DesktopWslEnvironment;
  const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
  const settings = yield* appSettings.get;
  const available = settings.localEnvironmentEnabled && (yield* wslEnvironment.recheckAvailability);
  // Listing distros without WSL runs the wsl.exe install stub, which prompts to install WSL.
  const distros = available ? yield* wslEnvironment.listDistros : [];
  const preflightError = yield* wslBackend.lastPreflightError;
  return {
    enabled: settings.wslBackendEnabled,
    distro: settings.wslDistro,
    available,
    wslOnly: settings.wslOnly,
    distros,
    preflightError: settings.wslOnly ? null : Option.getOrNull(preflightError),
  };
});

const readLaunchEnvironmentState: Effect.Effect<
  DesktopLaunchEnvironmentState,
  never,
  | DesktopEnvironment.DesktopEnvironment
  | DesktopState.DesktopState
  | DesktopBackendPool.DesktopBackendPool
  | DesktopAppSettings.DesktopAppSettings
  | DesktopWslEnvironment.DesktopWslEnvironment
  | DesktopWslBackend.DesktopWslBackend
> = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const wslState = yield* readWslState;
  const settings = yield* appSettings.get;
  const awaitingStartupSelection = yield* Ref.get(state.awaitingStartupEnvironmentSelection);

  const primary = yield* pool.primary;
  const primaryConfig = yield* primary.currentConfig;
  const activeDistro = Option.match(primaryConfig, {
    onNone: () => (settings.wslBackendEnabled ? settings.wslDistro : null),
    onSome: (config) => config.runningDistro ?? null,
  });
  const configuredMode = configuredModeFromSettings(settings);
  const activeMode: DesktopLaunchEnvironmentMode = Option.match(primaryConfig, {
    onNone: () => configuredMode,
    onSome: (config) =>
      config.runningDistro !== undefined
        ? "wsl-only"
        : settings.wslBackendEnabled && !settings.wslOnly
          ? "windows-and-wsl"
          : "windows",
  });

  return {
    platform: environment.platform,
    supported: environment.platform === "win32",
    promptOnStartup: settings.promptEnvironmentOnStartup,
    awaitingStartupSelection,
    activeMode,
    configuredMode,
    activeDistro,
    configuredDistro: settings.wslDistro,
    wslAvailable: wslState.available,
    distros: wslState.distros,
    preflightError: wslState.preflightError,
  };
});

export const getWslState = makeIpcMethod({
  channel: IpcChannels.GET_WSL_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.getState")(function* () {
    return yield* readWslState;
  }),
});

export const setWslBackendEnabled = makeIpcMethod({
  channel: IpcChannels.SET_WSL_BACKEND_ENABLED_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setEnabled")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const previousSettings = yield* appSettings.get;
    const updateSettings = enabled
      ? appSettings.setWslBackendEnabled(true)
      : appSettings.applyWslWindowsFallback;
    const change = yield* updateSettings;
    const settings = yield* appSettings.get;
    const changedWslOnlyPrimary = enabled
      ? settings.wslOnly
      : previousSettings.wslBackendEnabled && previousSettings.wslOnly;
    if (changedWslOnlyPrimary && change.changed) {
      const state = yield* readWslState;
      yield* lifecycle.relaunch(`wslBackendEnabled=${enabled}`, {
        extraArgs: [DesktopLifecycle.SKIP_ENV_PICKER_ARG],
      });
      return state;
    }
    // Reconcile never fails, so no rollback is needed.
    yield* wslBackend.reconcile;
    return yield* readWslState;
  }),
});

export const setWslDistro = makeIpcMethod({
  channel: IpcChannels.SET_WSL_DISTRO_CHANNEL,
  payload: Schema.NullOr(Schema.String),
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setDistro")(function* (distro) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const change = yield* appSettings.setWslDistro(distro);
    const settings = yield* appSettings.get;
    // WSL-only primary backends capture their distro at startup; relaunch to change it.
    if (settings.wslBackendEnabled && settings.wslOnly && change.changed) {
      const state = yield* readWslState;
      yield* lifecycle.relaunch(`wslDistro=${distro ?? "default"}`, {
        extraArgs: [DesktopLifecycle.SKIP_ENV_PICKER_ARG],
      });
      return state;
    }
    yield* wslBackend.reconcile;
    return yield* readWslState;
  }),
});

export const setWslOnly = makeIpcMethod({
  channel: IpcChannels.SET_WSL_ONLY_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopWslStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setOnly")(function* (enabled) {
    // The pool captures its primary at initialization; disabled WSL can stage mode changes until enable.
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;
    const change = yield* appSettings.setWslOnly(enabled);
    const state = yield* readWslState;
    if (state.enabled && change.changed) {
      yield* lifecycle.relaunch(`wslOnly=${enabled}`, {
        extraArgs: [DesktopLifecycle.SKIP_ENV_PICKER_ARG],
      });
    }
    return state;
  }),
});

export const getLaunchEnvironmentState = makeIpcMethod({
  channel: IpcChannels.GET_LAUNCH_ENVIRONMENT_STATE_CHANNEL,
  payload: Schema.Void,
  result: DesktopLaunchEnvironmentStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.getLaunchEnvironmentState")(function* () {
    return yield* readLaunchEnvironmentState;
  }),
});

export const setPromptEnvironmentOnStartup = makeIpcMethod({
  channel: IpcChannels.SET_PROMPT_ENVIRONMENT_ON_STARTUP_CHANNEL,
  payload: Schema.Boolean,
  result: DesktopLaunchEnvironmentStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.setPromptEnvironmentOnStartup")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    yield* appSettings.setPromptEnvironmentOnStartup(enabled);
    return yield* readLaunchEnvironmentState;
  }),
});

export const selectLaunchEnvironment = makeIpcMethod({
  channel: IpcChannels.SELECT_LAUNCH_ENVIRONMENT_CHANNEL,
  payload: DesktopLaunchEnvironmentSelectionSchema,
  result: DesktopLaunchEnvironmentStateSchema,
  handler: Effect.fn("desktop.ipc.wsl.selectLaunchEnvironment")(function* (selection) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const desktopState = yield* DesktopState.DesktopState;
    const wslBackend = yield* DesktopWslBackend.DesktopWslBackend;
    const lifecycle = yield* DesktopLifecycle.DesktopLifecycle;

    const awaitingStartup = yield* Ref.get(desktopState.awaitingStartupEnvironmentSelection);
    const previous = yield* appSettings.get;
    const previousMode = configuredModeFromSettings(previous);
    const previousDistro = previous.wslDistro;

    yield* appSettings.setLaunchEnvironment({
      mode: selection.mode,
      distro: selection.distro,
      ...(selection.promptOnStartup === undefined
        ? {}
        : { promptOnStartup: selection.promptOnStartup }),
    });

    if (awaitingStartup) {
      yield* Ref.set(desktopState.awaitingStartupEnvironmentSelection, false);
      yield* Deferred.succeed(desktopState.startupEnvironmentSelected, true);
      return yield* readLaunchEnvironmentState;
    }

    const next = yield* appSettings.get;
    const nextMode = configuredModeFromSettings(next);
    const primaryModeChanged =
      (previousMode === "wsl-only") !== (nextMode === "wsl-only") ||
      (nextMode === "wsl-only" && previousDistro !== next.wslDistro);

    if (primaryModeChanged) {
      const nextState = yield* readLaunchEnvironmentState;
      yield* lifecycle.relaunch(`launchEnvironment=${nextMode}:${next.wslDistro ?? "default"}`, {
        extraArgs: [DesktopLifecycle.SKIP_ENV_PICKER_ARG],
      });
      return nextState;
    }

    yield* wslBackend.reconcile;
    return yield* readLaunchEnvironmentState;
  }),
});
