import { buildSafeChildEnv, redactSecrets } from "@hoa/agent-runtime";
import type { AgentCliInfo, AgentType, EnvironmentHealth } from "@hoa/contracts";
import { execFile } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

function candidatePaths(binary: string): string[] {
  const systemPath = buildSafeChildEnv().PATH ?? "";
  return [...new Set([...(process.env.PATH ?? "").split(delimiter), ...systemPath.split(delimiter)])]
    .filter(Boolean).map(dir => resolve(dir, binary));
}

export function findAgentBinary(agent: AgentType): string | null {
  return candidatePaths(agent === "claude-code" ? "claude" : "codex").find(file => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

async function probe(agentType: AgentType, hoaHome: string): Promise<AgentCliInfo> {
  const binaryPath = findAgentBinary(agentType);
  if (!binaryPath) return { agentType, installed: false, binaryPath, version: null, error: "CLI was not found on PATH" };
  const env = buildSafeChildEnv();
  env.PATH = [dirname(process.execPath), dirname(binaryPath), env.PATH].join(delimiter);
  env.CODEX_HOME = join(hoaHome, "health", "codex");
  env.CLAUDE_CONFIG_DIR = join(hoaHome, "health", "claude");
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  return new Promise(resolveProbe => {
    execFile(binaryPath, ["--version"], { env, cwd: tmpdir(), timeout: 3_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 },
      (error, stdout, stderr) => {
        const version = (stdout.trim() || stderr.trim()).split(/\r?\n/).find(line => /\d+\.\d+/.test(line));
        resolveProbe({
          agentType, installed: true, binaryPath, version: !error && version ? redactSecrets(version, []) : null,
          ...(error || !version ? { error: "Could not read CLI version" } : {}),
        });
      });
  });
}

export async function inspectEnvironmentHealth(hoaHome: string): Promise<EnvironmentHealth> {
  const wslDistroName = process.platform === "linux" ? process.env.WSL_DISTRO_NAME || null : null;
  let procVersion = "";
  if (process.platform === "linux") {
    try { procVersion = readFileSync("/proc/version", "utf8"); } catch { /* WSL_DISTRO_NAME can still identify WSL. */ }
  }
  return {
    platform: process.platform, arch: process.arch, isWsl: !!wslDistroName || /microsoft|wsl/i.test(procVersion),
    wslDistroName, nodeVersion: process.version, hoaHome,
    agents: await Promise.all([probe("claude-code", hoaHome), probe("codex", hoaHome)]),
    onlineFeaturesDisabled: true, checkedAt: new Date().toISOString(),
  };
}
