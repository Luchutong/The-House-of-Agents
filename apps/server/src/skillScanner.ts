import type { DiscoveredSkill, SkillSourceKind } from "@hoa/contracts";
import { opendirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { readWorkspaceFileContent, resolveContainedPath } from "./fileBrowser.js";

const maxSkillBytes = 64 * 1024;

function frontmatterValue(value: string): string {
  if (value.startsWith('"')) {
    const quoted = /^"(?:[^"\\]|\\.)*"/.exec(value)?.[0];
    if (quoted) {
      try { return JSON.parse(quoted) as string; } catch { return quoted.slice(1, -1); }
    }
  }
  if (value.startsWith("'")) {
    const quoted = /^'(?:[^']|'')*'/.exec(value)?.[0];
    if (quoted) return quoted.slice(1, -1).replaceAll("''", "'");
  }
  return value.replace(/(?:^|\s+)#.*$/, "").trim();
}

function skillMetadata(content: string, filePath: string): Pick<DiscoveredSkill, "name" | "description"> {
  const lines = content.replace(/^\uFEFF/, "").split(/\r?\n/);
  const end = lines[0]?.trimEnd() === "---" ? lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/.test(line)) : -1;
  const fields: Partial<Record<"name" | "description", string>> = {};
  for (let index = 1; index < end; index++) {
    const field = /^(name|description):\s*(.*)$/.exec(lines[index]!);
    if (!field) continue;
    const key = field[1] as "name" | "description";
    const value = field[2]!;
    if (/^[>|][+-]?(?:\s+#.*)?$/.test(value)) {
      const block: string[] = [];
      while (index + 1 < end && /^(?:\s|$)/.test(lines[index + 1]!)) block.push(lines[++index]!.trim());
      fields[key] = block.join("\n").trim();
      if (value.startsWith(">")) {
        fields[key] = fields[key].replace(/\n(\n*)/g, (_, blank: string) => blank || " ");
      }
    } else {
      fields[key] = frontmatterValue(value);
    }
  }
  return {
    name: fields.name?.trim() || basename(dirname(filePath)),
    description: fields.description?.trim() || lines.slice(end + 1).map(line => line.trim())
      .find(line => line && !line.startsWith("#")) || "",
  };
}

function normalizeSlashName(name: string): string {
  return name.toLowerCase().trim().replace(/\s+/g, "-").replace(/[^a-z0-9_:-]/g, "");
}

export function discoverSkills(workspaceRoot: string): DiscoveredSkill[] {
  const home = homedir();
  const roots: Array<{ base: string; path: string; source: SkillSourceKind }> = [
    ...[".claude/skills", ".codex/skills", ".agents/skills", "skills"].map(path => ({ base: workspaceRoot, path, source: "workspace" as const })),
    { base: home, path: ".claude/skills", source: "claude_user" },
    { base: home, path: ".codex/skills", source: "codex_user" },
    { base: home, path: ".agents/skills", source: "agents_user" },
  ];
  const skills = new Map<string, DiscoveredSkill>();
  for (const { base, path, source } of roots) {
    let root: string;
    try { root = resolveContainedPath(base, path); } catch { continue; }
    const queue = [{ path: "", depth: 0 }];
    const visited = new Set<string>();
    let remaining = 1500;
    for (let index = 0; index < queue.length && remaining > 0 && skills.size < 100; index++) {
      const current = queue[index]!;
      try {
        const target = resolveContainedPath(root, current.path);
        if (visited.has(target) || !statSync(target).isDirectory()) continue;
        visited.add(target);
        const directory = opendirSync(target);
        try {
          while (remaining > 0 && skills.size < 100) {
            const entry = directory.readSync();
            if (!entry) break;
            remaining--;
            const child = join(current.path, entry.name);
            if (entry.name === "SKILL.md" && (entry.isFile() || entry.isSymbolicLink())) {
              try {
                const preview = readWorkspaceFileContent(root, child, maxSkillBytes);
                if (preview.binary || preview.truncated) continue;
                const filePath = join(target, entry.name);
                const metadata = skillMetadata(preview.content, filePath);
                const slashName = normalizeSlashName(metadata.name) || normalizeSlashName(basename(dirname(filePath)));
                if (!slashName || skills.has(slashName)) continue;
                skills.set(slashName, { ...metadata, id: `${source}:${slashName}`, slashName, source, filePath });
              } catch { /* Ignore files that are inaccessible or escape the scan root. */ }
            } else if (current.depth < 3 && (entry.isDirectory() || entry.isSymbolicLink())) {
              queue.push({ path: child, depth: current.depth + 1 });
            }
          }
        } finally {
          directory.closeSync();
        }
      } catch { /* A skill root or directory may be missing or inaccessible. */ }
    }
    if (skills.size >= 100) break;
  }
  return [...skills.values()].sort((a, b) => a.slashName.localeCompare(b.slashName));
}
