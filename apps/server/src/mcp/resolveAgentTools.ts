import {
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  mcpServerTransportSummary,
  type ProjectId,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ServerProvider,
  type ServerSettings,
  type SubagentMcpScope,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import {
  applyThreadToolOverrides,
  isSkillDisabled,
  isT3McpServer,
} from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";

import type { McpProviderSessionTools } from "@t3tools/provider-core/server/mcpSession";

export interface ResolveAgentToolsOptions {
  /** Narrowing scope set on a delegated subagent child thread (can only subtract, never add). */
  readonly subagentMcpScope?: SubagentMcpScope | undefined;
}

function applySubagentMcpScope(
  servers: ReadonlyArray<ResolvedMcpServer>,
  scope: SubagentMcpScope | undefined,
): ReadonlyArray<ResolvedMcpServer> {
  if (scope === undefined || scope === "inherit") return servers;
  if (scope === "none") return [];
  const allowed = new Set<string>(scope);
  return servers.filter((server) => allowed.has(server.name));
}

/**
 * Resolves enabled MCP servers and disabled skills for a thread.
 * In `workspace-strict` mode, per-thread MCP overrides are ignored and subagents may only narrow via `subagentMcpScope`.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
  options?: ResolveAgentToolsOptions,
): McpProviderSessionTools {
  const strictWorkspace = settings.mcpIsolationMode === "workspace-strict";
  const effectiveOverrides: ThreadToolOverrides | undefined =
    strictWorkspace && threadOverrides !== undefined
      ? threadOverrides.skills === undefined
        ? undefined
        : { skills: threadOverrides.skills }
      : threadOverrides;
  const effective = applyThreadToolOverrides(
    resolveProjectSettings(settings, projectId).settings,
    effectiveOverrides,
  );
  const workspaceServers: ResolvedMcpServer[] = Object.entries(effective.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name, server]) => ({
      name,
      transport: server.transport,
      ...(server.sharing === undefined ? {} : { sharing: server.sharing }),
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const servers = applySubagentMcpScope(workspaceServers, options?.subagentMcpScope);
  // A server T3 itself gives the agent has its own switch; the list only reaches the agent's own.
  const agentServersOff = settings.disabledAgentMcpServers.filter(
    (name) => !isT3McpServer(settings, name),
  );
  return agentTools(servers, effective.disabledSkills, agentServersOff);
}

export function agentTools(
  servers: ReadonlyArray<ResolvedMcpServer>,
  skills: ReadonlyArray<string>,
  agentServersOff: ReadonlyArray<string> = [],
): McpProviderSessionTools {
  const disabledSkills = [...new Set(skills)].toSorted();
  const disabledAgentMcpServers = [...new Set(agentServersOff)].toSorted();
  const fingerprint =
    servers.length === 0 && disabledSkills.length === 0 && disabledAgentMcpServers.length === 0
      ? ""
      : JSON.stringify({ servers, disabledSkills, disabledAgentMcpServers });
  return {
    servers,
    disabledSkills,
    ...(disabledAgentMcpServers.length === 0 ? {} : { disabledAgentMcpServers }),
    fingerprint,
  };
}

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

/**
 * What a thread's sessions get, for a client to show. Skills come from the
 * providers' own scans; one a provider's config already turns off is left out,
 * since T3 can only add "off" rules.
 */
export function listAgentTools(input: {
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly overrides: ThreadToolOverrides | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The folder the thread's agents work in; its scanned skills replace the machine's, as in the composer. */
  readonly cwd?: string | undefined;
}): AgentToolsList {
  const project = resolveProjectSettings(input.settings, input.projectId).settings;
  const strictWorkspace = input.settings.mcpIsolationMode === "workspace-strict";
  const effectiveOverrides: ThreadToolOverrides | undefined =
    strictWorkspace && input.overrides !== undefined
      ? input.overrides.skills === undefined
        ? undefined
        : { skills: input.overrides.skills }
      : input.overrides;
  const effective = applyThreadToolOverrides(project, effectiveOverrides);
  const projectEntries =
    input.projectId === null
      ? undefined
      : input.settings.projectSettingsOverrides[input.projectId]?.mcpServers;
  const mcpServers = Object.entries(project.mcpServers)
    .map(([name, server]): AgentToolsMcpServer => {
      const own = projectEntries !== undefined && Object.hasOwn(projectEntries, name);
      return {
        name,
        summary: mcpServerTransportSummary(server.transport),
        definedBy: own && projectEntries[name]!.transport !== undefined ? "project" : "settings",
        settingsEnabled: server.enabled,
        enabled: effective.mcpServers[name]!.enabled,
      };
    })
    .toSorted(byName);
  const skills = new Map<
    string,
    { name: string; description?: string; providers: ProviderInstanceId[] }
  >();
  for (const provider of input.providers) {
    const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === input.cwd);
    for (const skill of workspace?.skills ?? provider.skills) {
      if (!skill.enabled) continue;
      const key = skill.name.toLowerCase();
      const entry = skills.get(key) ?? {
        name: skill.name,
        ...(skill.description === undefined ? {} : { description: skill.description }),
        providers: [],
      };
      if (!entry.providers.includes(provider.instanceId)) entry.providers.push(provider.instanceId);
      skills.set(key, entry);
    }
  }
  return {
    mcpServers,
    mcpIsolationMode: input.settings.mcpIsolationMode,
    skills: [...skills.values()]
      .map((skill): AgentToolsSkill => ({
        ...skill,
        settingsEnabled: !isSkillDisabled(project.disabledSkills, skill.name),
        enabled: !isSkillDisabled(effective.disabledSkills, skill.name),
      }))
      .toSorted(byName),
  };
}
