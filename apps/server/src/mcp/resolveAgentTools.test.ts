import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import { describe, expect, it } from "vite-plus/test";

import { listAgentTools, resolveAgentTools } from "./resolveAgentTools.ts";

const projectId = ProjectId.make("project-a");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

const skill = (name: string, enabled = true) => ({ name, path: `/skills/${name}`, enabled });
const provider = (
  instanceId: ProviderInstanceId,
  skills: ReturnType<typeof skill>[],
): ServerProvider => ({ instanceId, skills }) as unknown as ServerProvider;

const legacySettings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpIsolationMode: "legacy" as const,
  mcpServers: {
    github: {
      enabled: false,
      transport: { type: "http", url: "https://api.example.com/mcp", headers: [] },
    },
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  disabledSkills: ["grill-me"],
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

describe("listAgentTools", () => {
  it("shows the thread's switches next to what settings give in legacy mode", () => {
    const overrides = { mcpServers: { github: true, docs: false }, skills: { "grill-me": true } };
    const listed = listAgentTools({
      settings: legacySettings,
      projectId,
      overrides,
      providers: [
        provider(claude, [skill("grill-me"), skill("Review"), skill("off-in-provider", false)]),
        provider(codex, [skill("review")]),
      ],
    });

    expect(listed.mcpServers).toEqual([
      {
        name: "docs",
        summary: "node docs.mjs",
        definedBy: "settings",
        settingsEnabled: true,
        enabled: false,
      },
      {
        name: "github",
        summary: "https://api.example.com/mcp",
        definedBy: "settings",
        settingsEnabled: false,
        enabled: true,
      },
      {
        name: "tracker",
        summary: "tracker-mcp",
        definedBy: "project",
        settingsEnabled: true,
        enabled: true,
      },
    ]);
    // Skills are one row per name across providers; one a provider turned off is not offered.
    expect(listed.skills).toEqual([
      { name: "grill-me", providers: [claude], settingsEnabled: false, enabled: true },
      { name: "Review", providers: [claude, codex], settingsEnabled: true, enabled: true },
    ]);
    // Sessions get the same answer the list shows.
    expect(
      resolveAgentTools(legacySettings, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["github", "tracker"]);
  });
});

describe("resolveAgentTools", () => {
  it("turns off only the agents' own servers, never one T3 gives them", () => {
    const off = {
      ...legacySettings,
      disabledAgentMcpServers: ["figma", "docs", "tracker", "figma"],
    };
    const tools = resolveAgentTools(off, projectId);
    expect(tools.disabledAgentMcpServers).toEqual(["figma"]);
    expect(tools.servers.map((server) => server.name)).toEqual(["docs", "tracker"]);
    // The notice and every project agree: a name T3 defines in a project is never "turned off".
    expect(resolveAgentTools(off, null).disabledAgentMcpServers).toEqual(["figma"]);
    expect(["figma", "docs", "tracker"].filter((name) => isAgentMcpServerOff(off, name))).toEqual([
      "figma",
    ]);
  });

  it("enforces default-deny workspace whitelist and subagent narrowing in workspace-strict mode", () => {
    const strictSettings = {
      ...legacySettings,
      mcpIsolationMode: "workspace-strict" as const,
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            docs: { enabled: true },
            tracker: {
              enabled: true,
              transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
            },
          },
        },
      },
    } satisfies ServerSettings;

    // Unlisted global server (`github`) stays off, and thread MCP overrides are ignored.
    const overrides = { mcpServers: { github: true, docs: false }, skills: { "grill-me": true } };
    expect(
      resolveAgentTools(strictSettings, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["docs", "tracker"]);
    // Skill overrides still work even when thread MCP overrides are locked to workspace policy.
    expect(resolveAgentTools(strictSettings, projectId, overrides).disabledSkills).toEqual([]);

    // Another workspace with no whitelist gets zero global servers.
    expect(resolveAgentTools(strictSettings, ProjectId.make("project-b")).servers).toEqual([]);

    // Subagent MCP scope can narrow ("none" or subset) and never elevate outside workspace whitelist.
    expect(
      resolveAgentTools(strictSettings, projectId, undefined, { subagentMcpScope: "none" }).servers,
    ).toEqual([]);
    expect(
      resolveAgentTools(strictSettings, projectId, undefined, {
        subagentMcpScope: ["docs", "github"],
      }).servers.map((server) => server.name),
    ).toEqual(["docs"]);
  });
});
