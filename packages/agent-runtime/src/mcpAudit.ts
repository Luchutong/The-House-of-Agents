import type { DiscoveredMcpServer, McpVerificationReport, ProjectAutoDiscoveryFinding } from "@hoa/contracts";
import { openSync, closeSync, constants, fstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const projectFiles = [
  [".mcp.json", "claude-mcp-json"],
  [".claude/settings.json", "claude-project-settings"],
  [".claude/settings.local.json", "claude-project-settings"],
  [".codex/config.toml", "codex-project-config"],
] as const;

function readProjectConfig(file: string): string | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) throw new Error("Expected a regular config file");
    return readFileSync(fd, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Cannot read project MCP configuration at ${file}`, { cause: error });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function jsonServerNames(contents: string): string[] {
  const config: unknown = JSON.parse(contents);
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Expected a JSON object");
  const { mcpServers } = config as { mcpServers?: unknown };
  if (mcpServers === undefined) return [];
  if (!mcpServers || typeof mcpServers !== "object" || Array.isArray(mcpServers)) {
    throw new Error("Expected an mcpServers object");
  }
  return Object.keys(mcpServers);
}

// TOML also permits quoted dotted keys and inline tables. Tokenizing strings
// keeps headings in multiline prompts and other string values out of the audit.
function codexServerNames(contents: string): string[] {
  const tokens = contents.match(/"""(?:\\[\s\S]|(?!""")[\s\S])*"""{1,3}|'''(?:(?!''')[\s\S])*'''(?:'{1,2})?|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*|\r?\n|[^\s.[\]{}=,"'#]+|[^\s]/g) ?? [];
  let index = 0;
  const names = new Set<string>();
  let table: string[] = [];
  let lineStart = true;
  function keyPath() {
    const keys: string[] = [];
    while (index < tokens.length) {
      const token = tokens[index];
      if (!token || !/^(?:[\w-]+|"[^]*"|'[^]*')$/.test(token)) break;
      index++;
      keys.push(token.startsWith('"') ? JSON.parse(token.replace(/\\U([0-9a-fA-F]{8})/g,
        (_, code: string) => JSON.stringify(String.fromCodePoint(parseInt(code, 16))).slice(1, -1)))
        : token.startsWith("'") ? token.slice(1, -1) : token);
      if (tokens[index] !== ".") break;
      index++;
    }
    return keys;
  }
  function inlineTable(prefix: string[]) {
    index++;
    while (index < tokens.length && tokens[index] !== "}") {
      const start = index;
      const keys = keyPath();
      if (!keys.length || tokens[index] !== "=") break;
      index++;
      register([...prefix, ...keys]);
      if (index === start || tokens[index] !== ",") break;
      index++;
    }
    if (tokens[index] === "}") index++;
  }
  function register(keys: string[]) {
    if (keys[0] !== "mcp_servers") return;
    if (keys.length > 1 && keys[1] !== undefined) names.add(keys[1]);
    if (tokens[index] === "{") {
      if (keys.length === 1) inlineTable(keys);
      else skipValue();
    } else skipValue();
  }
  function skipValue() {
    const opening = tokens[index++];
    if (opening !== "[" && opening !== "{") return;
    const closing = opening === "[" ? "]" : "}";
    while (index < tokens.length && tokens[index] !== closing) skipValue();
    if (tokens[index] === closing) index++;
  }
  while (index < tokens.length) {
    const token = tokens[index];
    if (token?.endsWith("\n")) { index++; lineStart = true; continue; }
    if (!lineStart || token?.startsWith("#")) { index++; continue; }
    lineStart = false;
    if (token === "[") {
      index++;
      if (tokens[index] === "[") index++;
      table = keyPath();
      if (table[0] === "mcp_servers" && table[1] !== undefined) names.add(table[1]);
    } else {
      const start = index;
      const keys = keyPath();
      if (keys.length && tokens[index] === "=") {
        index++;
        if (table[0] === "mcp_servers" || table.length === 0 && keys[0] === "mcp_servers") {
          register([...table, ...keys]);
        } else skipValue();
      } else if (index === start) index++;
    }
  }
  return [...names];
}

export function scanProjectAutoDiscovery(
  workspaceRoot: string,
  authorizedServerNames: Iterable<string>,
): ProjectAutoDiscoveryFinding[] {
  if (!statSync(workspaceRoot).isDirectory()) throw new Error("Expected a workspace directory");
  const authorized = new Set(authorizedServerNames);
  const findings: ProjectAutoDiscoveryFinding[] = [];
  for (const [relative, kind] of projectFiles) {
    const sourceFile = join(workspaceRoot, relative);
    const contents = readProjectConfig(sourceFile);
    if (contents === undefined) continue;
    let names: string[];
    try {
      names = kind === "codex-project-config" ? codexServerNames(contents) : jsonServerNames(contents);
    } catch (error) {
      throw new Error(`Cannot parse project MCP configuration at ${sourceFile}`, { cause: error });
    }
    for (const serverName of names) findings.push({
      sourceFile, serverName, kind, authorized: authorized.has(serverName),
    });
  }
  return findings;
}

export interface McpVerificationInput {
  sessionId: string;
  workspaceId: string;
  configuredServerNames: Iterable<string>;
  /** Null or undefined means the runtime could not be queried. */
  discoveredServers?: readonly DiscoveredMcpServer[] | null;
  projectFindings?: readonly ProjectAutoDiscoveryFinding[];
  /** True or a list of paths for project config layers the runtime actually loaded. */
  activeProjectLayers?: boolean | readonly string[];
  /** False when the runtime inventory is available but another check failed. */
  auditComplete?: boolean;
}

export function buildMcpVerificationReport(input: McpVerificationInput): McpVerificationReport {
  const configuredServerNames = [...new Set(input.configuredServerNames)];
  const configured = new Set(configuredServerNames);
  const discoveredServers = [...(input.discoveredServers ?? [])];
  const projectFindings = [...(input.projectFindings ?? [])];
  const unauthorizedServers: McpVerificationReport["unauthorizedServers"] = [];
  const seen = new Set<string>();
  function flag(name: string, source: string, detail: string) {
    const key = JSON.stringify([name, source, detail]);
    if (seen.has(key)) return;
    seen.add(key);
    unauthorizedServers.push({ name, source, detail });
  }

  for (const finding of projectFindings) {
    if (!finding.authorized || !configured.has(finding.serverName)) {
      flag(finding.serverName, finding.sourceFile, `Declared in ${finding.kind}`);
    }
  }
  for (const server of discoveredServers) {
    if (!configured.has(server.name) ||
        server.source === "project_config" || server.source === "user_config" || server.source === "builtin") {
      flag(server.name, server.source, "Discovered in the agent runtime outside the workbench configuration");
    }
  }
  const layers = input.activeProjectLayers === true ? ["Codex project configuration"] : input.activeProjectLayers || [];
  for (const layer of layers) flag("(project config layer)", layer, "Project configuration is active in the agent runtime");

  const verificationStatus = unauthorizedServers.length ? "unauthorized_detected"
    : input.discoveredServers == null || input.auditComplete === false ? "unverifiable" : "verified";
  return {
    sessionId: input.sessionId,
    workspaceId: input.workspaceId,
    verified: verificationStatus === "verified",
    verificationStatus,
    configuredServerNames,
    connectedServerNames: [...new Set(discoveredServers.filter(server => server.status === "connected").map(server => server.name))],
    discoveredServers,
    projectFindings,
    unauthorizedServers,
    checkedAt: new Date().toISOString(),
  };
}
