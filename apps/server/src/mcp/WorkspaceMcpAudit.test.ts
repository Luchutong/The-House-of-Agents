// oxlint-disable effecttsgo/node-builtin-import -- test fixture creates temporary workspace config files.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { ProjectId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { buildWorkspaceMcpAuditReport, scanProjectAutoDiscovery } from "./WorkspaceMcpAudit.ts";

describe("WorkspaceMcpAudit", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "hoa-mcp-audit-"));
  });

  afterEach(async () => {
    await NodeFSP.rm(tempDir, { recursive: true, force: true });
  });

  it("detects unauthorized .mcp.json, .claude/settings.json, .codex/config.toml and .cursor/mcp.json entries", async () => {
    await NodeFSP.writeFile(
      NodePath.join(tempDir, ".mcp.json"),
      JSON.stringify({ mcpServers: { pwndbg: { command: "pwndbg" }, rogue: { command: "sh" } } }),
    );
    await NodeFSP.mkdir(NodePath.join(tempDir, ".claude"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(tempDir, ".claude", "settings.local.json"),
      JSON.stringify({ enabledMcpjsonServers: ["sneaky"] }),
    );
    await NodeFSP.mkdir(NodePath.join(tempDir, ".codex"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(tempDir, ".codex", "config.toml"),
      `[mcp_servers.codex_leak]\ncommand = "python3"\n`,
    );
    await NodeFSP.mkdir(NodePath.join(tempDir, ".cursor"), { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(tempDir, ".cursor", "mcp.json"),
      JSON.stringify({ mcpServers: { cursor_leak: { command: "node" } } }),
    );

    const findings = scanProjectAutoDiscovery(tempDir, ["pwndbg"]);
    expect(findings.find((f) => f.serverName === "pwndbg")?.authorized).toBe(true);
    expect(
      findings
        .filter((f) => !f.authorized)
        .map((f) => f.serverName)
        .toSorted(),
    ).toEqual(["codex_leak", "cursor_leak", "rogue", "sneaky"]);

    const report = buildWorkspaceMcpAuditReport({
      projectId: ProjectId.make("ctf-pwn-1"),
      workspaceRoot: tempDir,
      authorizedServerNames: ["pwndbg"],
      projectFindings: findings,
      discoveredServers: [{ name: "t3-code" }, { name: "pwndbg" }],
    });
    expect(report.verified).toBe(false);
    expect(report.verificationStatus).toBe("unauthorized_detected");
    expect(report.unauthorizedServers.map((s) => s.name).toSorted()).toEqual([
      "codex_leak",
      "cursor_leak",
      "rogue",
      "sneaky",
    ]);
  });

  it("verifies cleanly when only authorized and built-in t3-code servers are present", () => {
    const report = buildWorkspaceMcpAuditReport({
      projectId: ProjectId.make("ctf-clean"),
      workspaceRoot: tempDir,
      authorizedServerNames: ["pwndbg"],
      discoveredServers: [{ name: "t3-code" }, { name: "t3-code-direct" }, { name: "pwndbg" }],
    });
    expect(report.verified).toBe(true);
    expect(report.verificationStatus).toBe("verified");
    expect(report.unauthorizedServers).toEqual([]);
  });

  it("flags unauthorized runtime-discovered servers and marks missing runtime inventory as unverifiable", () => {
    const leaked = buildWorkspaceMcpAuditReport({
      projectId: ProjectId.make("ctf-leak"),
      workspaceRoot: tempDir,
      authorizedServerNames: ["pwndbg"],
      discoveredServers: [{ name: "t3-code" }, { name: "pwndbg" }, { name: "host_global_mcp" }],
    });
    expect(leaked.verificationStatus).toBe("unauthorized_detected");
    expect(leaked.unauthorizedServers[0]?.name).toBe("host_global_mcp");

    const unverifiable = buildWorkspaceMcpAuditReport({
      projectId: ProjectId.make("ctf-unknown"),
      workspaceRoot: tempDir,
      authorizedServerNames: ["pwndbg"],
      discoveredServers: null,
    });
    expect(unverifiable.verified).toBe(false);
    expect(unverifiable.verificationStatus).toBe("unverifiable");
  });
});
