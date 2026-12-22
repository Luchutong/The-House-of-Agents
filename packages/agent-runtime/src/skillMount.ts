import {
  existsSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync,
} from "node:fs";
import { join } from "node:path";

export interface MountedSkillSource {
  readonly slashName: string;
  readonly skillDir: string;
}

const safeSkillDirName = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;

/**
 * Projects discovered skills into an agent's isolated config directory (`<isolatedDir>/skills/<slashName>`)
 * using directory symlinks. Keeps host `settings.json` / credentials / MCP configs 100% isolated while
 * letting Claude Code (`--setting-sources user`) and Codex (`$CODEX_HOME/skills`) natively mount all
 * workspace and user skills — and hot-reload them without restarting when updated.
 */
export function syncMountedSkills(
  isolatedConfigDir: string,
  skills: readonly MountedSkillSource[],
): string {
  const skillsDir = join(isolatedConfigDir, "skills");
  mkdirSync(skillsDir, { recursive: true, mode: 0o700 });

  const desired = new Map<string, string>();
  for (const skill of skills) {
    const name = skill.slashName.trim();
    if (!name || !safeSkillDirName.test(name) || name === "." || name === "..") continue;
    if (!existsSync(skill.skillDir)) continue;
    try {
      if (!statSync(skill.skillDir).isDirectory()) continue;
    } catch {
      continue;
    }
    if (!desired.has(name)) desired.set(name, skill.skillDir);
  }

  for (const entry of readdirSync(skillsDir)) {
    if (desired.has(entry)) continue;
    const stalePath = join(skillsDir, entry);
    try {
      const info = lstatSync(stalePath);
      if (info.isSymbolicLink() || info.isFile()) unlinkSync(stalePath);
      else rmSync(stalePath, { recursive: true, force: true });
    } catch {
      // Ignore concurrent cleanup errors.
    }
  }

  for (const [name, targetDir] of desired) {
    const linkPath = join(skillsDir, name);
    try {
      const existing = lstatSync(linkPath);
      if (existing.isSymbolicLink()) {
        unlinkSync(linkPath);
      } else {
        rmSync(linkPath, { recursive: true, force: true });
      }
    } catch {
      // Does not exist yet.
    }
    try {
      symlinkSync(targetDir, linkPath, process.platform === "win32" ? "junction" : "dir");
    } catch {
      // Ignore individual link failure rather than breaking agent launch.
    }
  }

  return skillsDir;
}
