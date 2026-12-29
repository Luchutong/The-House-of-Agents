// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous pre-start project auto-discovery audit reads local config files.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- path join for project auto-discovery config files.
import * as NodePath from "node:path";
import type {
  ProjectAutoDiscoveryFinding,
  ProjectAutoDiscoveryFindingKind,
  ProjectId,
  UnauthorizedMcpServer,
  WorkspaceMcpAuditReport,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { parse as parseJsonc } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

const BUILTIN_EXEMPT_MCP_SERVERS: ReadonlySet<string> = new Set(["t3-code", "t3-code-direct"]);

const PROJECT_AUTO_DISCOVERY_FILES: ReadonlyArray<
  readonly [relativePath: string, kind: ProjectAutoDiscoveryFindingKind]
> = [
  [".mcp.json", "mcp-json"],
  [".claude/settings.json", "claude-project-settings"],
  [".claude/settings.local.json", "claude-project-settings"],
  [".codex/config.toml", "codex-project-config"],
  [".cursor/mcp.json", "cursor-project-mcp"],
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function extractJsonMcpServerNames(contents: string): ReadonlyArray<string> {
  const parsed: unknown = parseJsonc(contents);
  if (!isRecord(parsed)) return [];
  const names = new Set<string>();
  const addRecord = (record: unknown) => {
    if (!isRecord(record)) return;
    for (const key of Object.keys(record)) {
      if (key.trim().length > 0) names.add(key);
    }
  };
  addRecord(parsed.mcpServers);
  // `.claude/settings*.json` may also declare enabledMcpjsonServers.
  if (Array.isArray(parsed.enabledMcpjsonServers)) {
    for (const item of parsed.enabledMcpjsonServers) {
      if (typeof item === "string" && item.trim().length > 0) names.add(item.trim());
    }
  }
  return [...names];
}

function extractCodexMcpServerNames(contents: string): ReadonlyArray<string> {
  const parsed: unknown = parseToml(contents);
  if (!isRecord(parsed) || !isRecord(parsed.mcp_servers)) return [];
  return Object.keys(parsed.mcp_servers).filter((key) => key.trim().length > 0);
}

function readLocalFileIfRegular(filePath: string): string | undefined {
  try {
    const stat = NodeFS.lstatSync(filePath);
    if (!stat.isFile()) return undefined;
    return NodeFS.readFileSync(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EACCES") return undefined;
    throw error;
  }
}

/**
 * Layer 1 (Pre-start static scan): inspects a workspace directory for auto-discovered
 * MCP configuration files that agents might silently load outside the workspace whitelist.
 */
export function scanProjectAutoDiscovery(
  workspaceRoot: string,
  authorizedServerNames: Iterable<string>,
): ReadonlyArray<ProjectAutoDiscoveryFinding> {
  try {
    if (!NodeFS.statSync(workspaceRoot).isDirectory()) return [];
  } catch {
    return [];
  }
  const authorized = new Set<string>([...authorizedServerNames, ...BUILTIN_EXEMPT_MCP_SERVERS]);
  const findings: ProjectAutoDiscoveryFinding[] = [];
  for (const [relativePath, kind] of PROJECT_AUTO_DISCOVERY_FILES) {
    const sourceFile = NodePath.join(workspaceRoot, relativePath);
    const contents = readLocalFileIfRegular(sourceFile);
    if (contents === undefined) continue;
    let names: ReadonlyArray<string>;
    try {
      names =
        kind === "codex-project-config"
          ? extractCodexMcpServerNames(contents)
          : extractJsonMcpServerNames(contents);
    } catch {
      findings.push({
        sourceFile,
        serverName: "(unparseable-config)",
        kind,
        authorized: false,
      });
      continue;
    }
    for (const serverName of names) {
      findings.push({
        sourceFile,
        serverName,
        kind,
        authorized: authorized.has(serverName),
      });
    }
  }
  return findings;
}

export interface RuntimeDiscoveredMcpServer {
  readonly name: string;
  readonly source?: string;
}

export interface BuildWorkspaceMcpAuditInput {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly authorizedServerNames: Iterable<string>;
  readonly projectFindings?: ReadonlyArray<ProjectAutoDiscoveryFinding>;
  /** Null/undefined means runtime inventory could not be queried (static-only or unverifiable). */
  readonly discoveredServers?: ReadonlyArray<RuntimeDiscoveredMcpServer> | null;
  readonly activeProjectLayers?: ReadonlyArray<string>;
  readonly auditComplete?: boolean;
}

/**
 * Combines Layer 1 (static project scan) and Layer 2 (runtime inventory) into a structured
 * workspace MCP audit report. Built-in `t3-code` / `t3-code-direct` servers are always exempt.
 */
export function buildWorkspaceMcpAuditReport(
  input: BuildWorkspaceMcpAuditInput,
): WorkspaceMcpAuditReport {
  const authorizedServerNames = [...new Set(input.authorizedServerNames)].toSorted();
  const allowed = new Set<string>([...authorizedServerNames, ...BUILTIN_EXEMPT_MCP_SERVERS]);
  const projectFindings = [
    ...(input.projectFindings ??
      scanProjectAutoDiscovery(input.workspaceRoot, authorizedServerNames)),
  ];
  const unauthorizedServers: UnauthorizedMcpServer[] = [];
  const seen = new Set<string>();
  const flag = (name: string, source: string, detail: string) => {
    const key = `${name}\0${source}\0${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    unauthorizedServers.push({ name, source, detail });
  };

  for (const finding of projectFindings) {
    if (!finding.authorized || !allowed.has(finding.serverName)) {
      flag(finding.serverName, finding.sourceFile, `Declared in ${finding.kind}`);
    }
  }
  for (const server of input.discoveredServers ?? []) {
    if (!allowed.has(server.name)) {
      flag(
        server.name,
        server.source ?? "agent-runtime",
        "Loaded by the agent runtime outside the workspace whitelist",
      );
    }
  }
  for (const layer of input.activeProjectLayers ?? []) {
    flag("(project-config-layer)", layer, "Active project configuration layer detected in runtime");
  }

  const verificationStatus =
    unauthorizedServers.length > 0
      ? "unauthorized_detected"
      : input.discoveredServers == null || input.auditComplete === false
        ? "unverifiable"
        : "verified";

  return {
    projectId: input.projectId,
    workspaceRoot: input.workspaceRoot,
    verified: verificationStatus === "verified",
    verificationStatus,
    authorizedServerNames,
    projectFindings,
    unauthorizedServers,
    checkedAt: DateTime.formatIso(DateTime.nowUnsafe()),
  };
}

export function formatUnauthorizedProjectMcpError(report: WorkspaceMcpAuditReport): string {
  const details = report.unauthorizedServers
    .map((entry) => `${entry.name} (${entry.source})`)
    .join(", ");
  return `Blocked by workspace MCP isolation: unauthorized MCP configuration detected in workspace (${details}). Authorize the server in this workspace's Tools settings, remove the project config file, or set the workspace audit policy to Warn only.`;
}

export class WorkspaceMcpAudit extends Context.Service<
  WorkspaceMcpAudit,
  {
    readonly scanWorkspace: (input: {
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly authorizedServerNames: Iterable<string>;
    }) => Effect.Effect<WorkspaceMcpAuditReport>;
    readonly recordRuntimeAudit: (
      input: BuildWorkspaceMcpAuditInput,
    ) => Effect.Effect<WorkspaceMcpAuditReport>;
    readonly getReport: (
      projectId: ProjectId,
    ) => Effect.Effect<WorkspaceMcpAuditReport | undefined>;
  }
>()("t3/mcp/WorkspaceMcpAudit") {}

const make = Effect.gen(function* () {
  const reports = yield* Ref.make(new Map<ProjectId, WorkspaceMcpAuditReport>());

  const store = (report: WorkspaceMcpAuditReport) =>
    Ref.update(reports, (map) => new Map(map).set(report.projectId, report)).pipe(
      Effect.as(report),
    );

  return WorkspaceMcpAudit.of({
    scanWorkspace: Effect.fn("WorkspaceMcpAudit.scanWorkspace")(function* ({
      projectId,
      workspaceRoot,
      authorizedServerNames,
    }) {
      const previous = (yield* Ref.get(reports)).get(projectId);
      const sortedNames = [...new Set(authorizedServerNames)].toSorted();
      const sameAuthorized =
        previous !== undefined &&
        previous.authorizedServerNames.length === sortedNames.length &&
        previous.authorizedServerNames.every((name, index) => name === sortedNames[index]);
      const report = buildWorkspaceMcpAuditReport({
        projectId,
        workspaceRoot,
        authorizedServerNames: sortedNames,
        // Preserve verified status only if runtime already verified the exact same authorized set
        // and static scan found no unauthorized files.
        discoveredServers:
          previous?.verificationStatus === "verified" &&
          previous.workspaceRoot === workspaceRoot &&
          sameAuthorized
            ? []
            : null,
      });
      return yield* store(report);
    }),
    recordRuntimeAudit: Effect.fn("WorkspaceMcpAudit.recordRuntimeAudit")(function* (input) {
      return yield* store(buildWorkspaceMcpAuditReport(input));
    }),
    getReport: Effect.fn("WorkspaceMcpAudit.getReport")(function* (projectId) {
      return (yield* Ref.get(reports)).get(projectId);
    }),
  });
});

export const layer = Layer.effect(WorkspaceMcpAudit, make);
