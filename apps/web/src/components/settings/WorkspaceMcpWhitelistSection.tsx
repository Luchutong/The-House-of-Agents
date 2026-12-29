import {
  mcpServerTransportSummary,
  type EnvironmentId,
  type McpIsolationMode,
  type McpServerConfig,
  type McpServerName,
  type McpServerProjectOverride,
  type McpServerSharingMode,
  type ProjectId,
  type ServerSettings,
  type WorkspaceMcpServerState,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { AlertTriangleIcon, RefreshCwIcon, ShieldCheckIcon, SquareIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError, useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function statusDotClass(status: WorkspaceMcpServerState["status"] | undefined): string {
  switch (status) {
    case "running":
      return "bg-emerald-500";
    case "starting":
      return "bg-amber-500";
    case "failed":
      return "bg-destructive";
    case "stopped":
    case "idle":
    default:
      return "bg-muted-foreground/40";
  }
}

export function WorkspaceMcpIsolationSection({
  environmentId,
  settings,
  canEdit,
  disabledReason,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings;
  readonly canEdit: boolean;
  readonly disabledReason?: string | undefined;
}) {
  const gt = useGT();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings);
  const isolationMode = settings.mcpIsolationMode;
  const auditPolicy = settings.mcpAuditPolicy;

  const updateIsolationMode = (next: string | null) => {
    if (next !== "workspace-strict" && next !== "legacy") return;
    if (next === isolationMode) return;
    void updateSettings({
      environmentId,
      input: { patch: { mcpIsolationMode: next } },
    });
  };

  const updateAuditPolicy = (next: string | null) => {
    if (next !== "block" && next !== "warn") return;
    if (next === auditPolicy) return;
    void updateSettings({
      environmentId,
      input: { patch: { mcpAuditPolicy: next } },
    });
  };

  return (
    <SettingsSection
      id="mcp-workspace-isolation"
      title={gt`Workspace MCP isolation`}
      description={
        <T>
          Keep MCP servers isolated per workspace while sharing active workspace instances across
          the main thread, side chat, and subagents.
        </T>
      }
    >
      <SettingsRow
        title={gt`Isolation mode`}
        description={
          isolationMode === "workspace-strict" ? (
            <T>
              Registry servers stay disabled by default and only run in workspaces that explicitly
              authorize them.
            </T>
          ) : (
            <T>Enabled registry servers apply to all workspaces unless overridden.</T>
          )
        }
        control={
          <Select value={isolationMode} disabled={!canEdit} onValueChange={updateIsolationMode}>
            <SelectTrigger size="sm" aria-label={gt`MCP isolation mode`} title={disabledReason}>
              <SelectValue>
                {isolationMode === "workspace-strict" ? gt`Workspace strict` : gt`Legacy (Global)`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="workspace-strict">
                <T>Workspace strict</T>
              </SelectItem>
              <SelectItem hideIndicator value="legacy">
                <T>Legacy (Global)</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={gt`Unauthorized project config policy`}
        description={
          <T>
            Controls what happens when a workspace directory contains auto-discovered MCP configs
            (.mcp.json, .claude/settings*.json, .codex/config.toml).
          </T>
        }
        control={
          <Select value={auditPolicy} disabled={!canEdit} onValueChange={updateAuditPolicy}>
            <SelectTrigger
              size="sm"
              aria-label={gt`Unauthorized project MCP policy`}
              title={disabledReason}
            >
              <SelectValue>
                {auditPolicy === "block" ? gt`Block & alert` : gt`Warn only`}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              <SelectItem hideIndicator value="block">
                <T>Block & alert</T>
              </SelectItem>
              <SelectItem hideIndicator value="warn">
                <T>Warn only</T>
              </SelectItem>
            </SelectPopup>
          </Select>
        }
      />
    </SettingsSection>
  );
}

export function WorkspaceMcpWhitelistSection({
  environmentId,
  project,
  showPath,
  settings,
  canWriteSettings,
}: {
  readonly environmentId: EnvironmentId;
  readonly project: { readonly id: ProjectId; readonly workspaceRoot: string };
  readonly showPath: boolean;
  readonly settings: ServerSettings;
  readonly canWriteSettings: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const restartServer = useAtomCommand(serverEnvironment.workspaceMcpRestart, {
    reportFailure: false,
  });
  const stopServer = useAtomCommand(serverEnvironment.workspaceMcpStop, { reportFailure: false });
  const statusQuery = useEnvironmentQuery(
    serverEnvironment.workspaceMcpStatus({
      environmentId,
      input: { projectId: project.id },
    }),
    m,
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const isolationMode: McpIsolationMode = settings.mcpIsolationMode;
  const projectOverrides = settings.projectSettingsOverrides[project.id]?.mcpServers ?? {};
  const runtimeByName = new Map(
    (statusQuery.data?.servers ?? []).map((entry) => [entry.name, entry] as const),
  );

  // Merge global registry entries with any project-own server definitions.
  const entries: Array<{
    readonly name: McpServerName;
    readonly config: McpServerConfig;
    readonly override: McpServerProjectOverride | undefined;
    readonly definedBy: "registry" | "project";
    readonly enabled: boolean;
    readonly sharing: McpServerSharingMode;
  }> = [];

  const allNames = new Set<string>([
    ...Object.keys(settings.mcpServers),
    ...Object.keys(projectOverrides),
  ]);

  for (const rawName of [...allNames].toSorted((a, b) => a.localeCompare(b))) {
    const name = rawName as McpServerName;
    const globalConfig = Object.hasOwn(settings.mcpServers, name)
      ? settings.mcpServers[name]
      : undefined;
    const override = Object.hasOwn(projectOverrides, name) ? projectOverrides[name] : undefined;
    const transport = override?.transport ?? globalConfig?.transport;
    if (transport === undefined) continue;
    const definedBy = override?.transport !== undefined ? "project" : "registry";
    const enabled =
      isolationMode === "workspace-strict"
        ? override?.enabled === true
        : (override?.enabled ?? globalConfig?.enabled ?? false);
    const sharing: McpServerSharingMode = override?.sharing ?? globalConfig?.sharing ?? "workspace";
    entries.push({
      name,
      config: { enabled, transport, sharing },
      override,
      definedBy,
      enabled,
      sharing,
    });
  }

  const toggleAuthorized = async (entry: (typeof entries)[number], nextEnabled: boolean) => {
    setBusyKey(`toggle:${entry.name}`);
    const nextOverride: McpServerProjectOverride | null =
      entry.definedBy === "project"
        ? {
            enabled: nextEnabled,
            ...(entry.override?.transport ? { transport: entry.override.transport } : {}),
            ...(entry.override?.sharing ? { sharing: entry.override.sharing } : {}),
          }
        : isolationMode === "workspace-strict"
          ? nextEnabled
            ? {
                enabled: true,
                ...(entry.override?.sharing ? { sharing: entry.override.sharing } : {}),
              }
            : null
          : {
              enabled: nextEnabled,
              ...(entry.override?.sharing ? { sharing: entry.override.sharing } : {}),
            };
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          setProjectMcpServer: {
            projectId: project.id,
            name: entry.name,
            server: nextOverride,
          },
        },
      },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't update ${{ server: entry.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    } else {
      statusQuery.refresh();
    }
  };

  const updateSharing = async (entry: (typeof entries)[number], nextSharing: string | null) => {
    if (nextSharing !== "workspace" && nextSharing !== "session") return;
    if (nextSharing === entry.sharing) return;
    setBusyKey(`sharing:${entry.name}`);
    const result = await updateSettings({
      environmentId,
      input: {
        patch: {
          setProjectMcpServer: {
            projectId: project.id,
            name: entry.name,
            server: {
              enabled: entry.enabled,
              ...(entry.override?.transport ? { transport: entry.override.transport } : {}),
              sharing: nextSharing,
            },
          },
        },
      },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't update sharing mode for ${{ server: entry.name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    } else {
      statusQuery.refresh();
    }
  };

  const handleRestart = async (name: McpServerName) => {
    setBusyKey(`restart:${name}`);
    const result = await restartServer({
      environmentId,
      input: { projectId: project.id, server: name },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't restart ${{ server: name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    } else {
      toastManager.add({ type: "success", title: gt`Restarted ${{ server: name }}` });
      statusQuery.refresh();
    }
  };

  const handleStop = async (name: McpServerName) => {
    setBusyKey(`stop:${name}`);
    const result = await stopServer({
      environmentId,
      input: { projectId: project.id, server: name },
    });
    setBusyKey(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Couldn't stop ${{ server: name }}`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
    } else {
      statusQuery.refresh();
    }
  };

  const authorizedCount = entries.filter((entry) => entry.enabled).length;
  const audit = statusQuery.data?.audit;
  const unauthorized = audit?.unauthorizedServers ?? [];

  return (
    <SettingsSection
      id={`workspace-mcp-whitelist-${project.id}`}
      title={gt`Workspace MCP whitelist`}
      description={
        <>
          <T>
            Only enabled servers are exposed to agents, side chats, and subagents in this workspace.
          </T>
          {showPath ? (
            <span className="mt-0.5 block truncate font-mono text-xs">{project.workspaceRoot}</span>
          ) : null}
        </>
      }
      headerAction={
        <div className="flex items-center gap-2">
          {unauthorized.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-destructive/40 bg-destructive/10 px-2.5 py-0.5 text-xs text-destructive">
              <AlertTriangleIcon aria-hidden className="size-3.5" />
              {gt`${{ count: unauthorized.length }} unauthorized`}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-0.5 text-xs text-muted-foreground">
              <ShieldCheckIcon aria-hidden className="size-3.5 text-success" />
              {gt`${{ enabled: authorizedCount }}/${{ total: entries.length }} authorized`}
            </span>
          )}
          <SharedTooltipTrigger
            label={gt`Refresh runtime status`}
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Refresh workspace MCP status`}
                onClick={() => statusQuery.refresh()}
              >
                <RefreshCwIcon
                  aria-hidden
                  className={statusQuery.isPending ? "animate-spin" : ""}
                />
              </Button>
            }
          />
        </div>
      }
    >
      {unauthorized.length > 0 ? (
        <div className="border-b border-destructive/25 bg-destructive/5 px-4 py-3 text-xs text-destructive">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
            <T>Unauthorized workspace MCP config detected</T>
          </div>
          <ul className="mt-1.5 space-y-0.5 font-mono text-xs text-destructive/90">
            {unauthorized.map((item) => (
              <li key={`${item.name}:${item.source}`} className="truncate">
                {item.name}: {item.source}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {entries.length === 0 ? (
        <SettingsRow
          title={<T>No registered MCP servers</T>}
          description={
            <T>
              Register MCP servers under All projects → Tools first, then enable them for this
              workspace here.
            </T>
          }
        />
      ) : (
        entries.map((entry) => {
          const runtime = runtimeByName.get(entry.name);
          const isBusy = busyKey !== null && busyKey.endsWith(`:${entry.name}`);
          const statusLabel =
            runtime?.status === "running"
              ? runtime.toolCount !== undefined
                ? gt`Running · ${{ clients: runtime.activeClients }} clients · ${{ tools: runtime.toolCount }} tools`
                : gt`Running · ${{ clients: runtime.activeClients }} clients`
              : runtime?.status === "starting"
                ? gt`Starting…`
                : runtime?.status === "failed"
                  ? runtime.lastError
                    ? gt`Failed · ${{ error: runtime.lastError }}`
                    : gt`Failed`
                  : entry.enabled
                    ? gt`Ready (lazy start)`
                    : gt`Not authorized`;

          return (
            <SettingsRow
              key={entry.name}
              title={
                <span className="flex min-w-0 flex-wrap items-center gap-2">
                  <span
                    aria-hidden
                    className={`size-2 shrink-0 rounded-full ${
                      entry.enabled ? statusDotClass(runtime?.status) : "bg-muted-foreground/25"
                    }`}
                  />
                  <span className="min-w-0 break-all font-medium">{entry.name}</span>
                  <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-3xs uppercase text-muted-foreground">
                    {entry.config.transport.type}
                  </span>
                  {entry.definedBy === "project" ? (
                    <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 text-3xs text-primary">
                      <T>Workspace-only</T>
                    </span>
                  ) : null}
                </span>
              }
              description={
                <span className="flex flex-col gap-0.5">
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {mcpServerTransportSummary(entry.config.transport)}
                  </span>
                  <span
                    className={
                      runtime?.status === "failed"
                        ? "truncate text-xs text-destructive"
                        : "text-xs text-muted-foreground/85"
                    }
                  >
                    {statusLabel}
                  </span>
                </span>
              }
              control={
                <div className="flex items-center gap-2">
                  {entry.enabled && isolationMode === "workspace-strict" ? (
                    <Select
                      value={entry.sharing}
                      disabled={!canWriteSettings || isBusy}
                      onValueChange={(value) => void updateSharing(entry, value)}
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={gt`Sharing mode for ${{ server: entry.name }}`}
                      >
                        <SelectValue>
                          {entry.sharing === "workspace" ? gt`Shared` : gt`Per-session`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="end" alignItemWithTrigger={false}>
                        <SelectItem hideIndicator value="workspace">
                          <T>Shared (Workspace)</T>
                        </SelectItem>
                        <SelectItem hideIndicator value="session">
                          <T>Per-session</T>
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                  ) : null}
                  {entry.enabled &&
                  (runtime?.status === "running" || runtime?.status === "failed") ? (
                    <>
                      <SharedTooltipTrigger
                        label={gt`Restart workspace instance`}
                        render={
                          <Button
                            size="icon-xs"
                            variant="outline"
                            disabled={!canWriteSettings || isBusy}
                            aria-label={gt`Restart ${{ server: entry.name }}`}
                            onClick={() => void handleRestart(entry.name)}
                          >
                            {busyKey === `restart:${entry.name}` ? (
                              <Spinner size="sm" />
                            ) : (
                              <RefreshCwIcon aria-hidden />
                            )}
                          </Button>
                        }
                      />
                      {runtime.status === "running" ? (
                        <SharedTooltipTrigger
                          label={gt`Stop workspace instance`}
                          render={
                            <Button
                              size="icon-xs"
                              variant="outline"
                              disabled={!canWriteSettings || isBusy}
                              aria-label={gt`Stop ${{ server: entry.name }}`}
                              onClick={() => void handleStop(entry.name)}
                            >
                              <SquareIcon aria-hidden />
                            </Button>
                          }
                        />
                      ) : null}
                    </>
                  ) : null}
                  <Switch
                    checked={entry.enabled}
                    disabled={!canWriteSettings || isBusy}
                    aria-label={gt`Authorize ${{ server: entry.name }} for this workspace`}
                    onCheckedChange={(checked) => void toggleAuthorized(entry, checked)}
                  />
                </div>
              }
            />
          );
        })
      )}
    </SettingsSection>
  );
}
