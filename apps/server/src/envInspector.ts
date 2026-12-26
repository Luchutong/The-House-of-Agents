import { buildSafeChildEnv, redactSecrets } from "@hoa/agent-runtime";
import type { AgentCliInfo, AgentType, EnvironmentHealth } from "@hoa/contracts";
import { execFile } from "node:child_process";
import { accessSync, constants, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";

function candidatePaths(binary: string): string[] {
  const systemPath = buildSafeChildEnv().PATH ?? "";
  const home = homedir();
  const dirs = [
    ...(process.env.PATH ?? "").split(delimiter), ...systemPath.split(delimiter),
    join(home, ".local", "bin"), join(home, ".bun", "bin"), join(home, ".npm-global", "bin"),
    join(home, ".local", "share", "pnpm"),
  ];
  return [...new Set(dirs.filter(Boolean).map(dir => resolve(dir, binary)))];
}

export function findExecutable(binary: string): string | null {
  return candidatePaths(binary).find(file => {
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  }) ?? null;
}

export function findAgentBinary(agent: AgentType): string | null {
  return findExecutable(agent === "claude-code" ? "claude" : "codex");
}

export async function probeAgentCli(agentType: AgentType, hoaHome: string): Promise<AgentCliInfo> {
  const binaryPath = findAgentBinary(agentType);
  if (!binaryPath) {
    return { agentType, installed: false, binaryPath, realBinaryPath: null, version: null, error: "CLI was not found on PATH" };
  }
  let realBinaryPath = binaryPath;
  try { realBinaryPath = realpathSync(binaryPath); } catch { /* The executable can still be probed by its original path. */ }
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
          agentType, installed: true, binaryPath, realBinaryPath, version: !error && version ? redactSecrets(version, []) : null,
          ...(error || !version ? { error: "Could not read CLI version" } : {}),
        });
      });
  });
}

export function isWslEnvironment(): boolean {
  if (process.platform !== "linux") return false;
  if (process.env.WSL_DISTRO_NAME) return true;
  try { return /microsoft|wsl/i.test(readFileSync("/proc/version", "utf8")); } catch { return false; }
}

export async function inspectEnvironmentHealth(hoaHome: string): Promise<EnvironmentHealth> {
  const wslDistroName = process.platform === "linux" ? process.env.WSL_DISTRO_NAME || null : null;
  return {
    platform: process.platform, arch: process.arch, isWsl: isWslEnvironment(),
    wslDistroName, nodeVersion: process.version, hoaHome, homeDir: homedir(),
    agents: await Promise.all([probeAgentCli("claude-code", hoaHome), probeAgentCli("codex", hoaHome)]),
    onlineFeaturesDisabled: true, checkedAt: new Date().toISOString(),
  };
}
