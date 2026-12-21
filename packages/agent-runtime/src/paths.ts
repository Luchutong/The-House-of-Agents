import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export function resolveHoaHome(override?: string): string {
  return path.resolve(override || process.env.HOA_HOME || path.join(homedir(), ".house-of-agents"));
}

function makeDir(parent: string, name: string) {
  if (!name || name === "." || name === ".." || path.basename(name) !== name) {
    throw new Error("Invalid runtime directory name");
  }
  const dir = path.join(parent, name);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error("Unsafe runtime directory");
  return dir;
}

export function ensureWorkspaceRuntimeDirs(hoaHome: string, workspaceId: string) {
  const root = makeDir(makeDir(resolveHoaHome(hoaHome), "workspaces"), workspaceId);
  const dir = (name: string) => makeDir(root, name);
  const agents = dir("agents");
  return {
    root, agents, config: dir("config"), mcp: dir("mcp"), skills: dir("skills"),
    memory: dir("memory"), sessions: dir("sessions"), logs: dir("logs"),
    forSession(sessionId: string) {
      const session = makeDir(agents, sessionId);
      return { codexHome: makeDir(session, "codex-home"), claudeConfig: makeDir(session, "claude-config") };
    },
  };
}

export function ensureSessionRuntimeDirs(hoaHome: string, workspaceId: string, sessionId: string) {
  return ensureWorkspaceRuntimeDirs(hoaHome, workspaceId).forSession(sessionId);
}

// Preserve symlink resolution for the existing prefix of a not-yet-created workspace.
function canonical(root: string): string {
  try {
    return realpathSync.native(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || path.dirname(root) === root) throw error;
    return path.join(canonical(path.dirname(root)), path.basename(root));
  }
}

export function detectOverlappingWorkspaces(workspaces: readonly { id: string; rootPath: string }[]) {
  const roots = workspaces.map(({ id, rootPath }) => ({ id, root: canonical(path.resolve(rootPath)) }));
  const result = new Map<string, string[]>();
  function contains(a: string, b: string) {
    const relative = path.relative(a, b);
    return relative !== ".." && !relative.startsWith("../");
  }
  for (const a of roots) {
    const ids = roots.filter(b => b.id !== a.id && (contains(a.root, b.root) || contains(b.root, a.root)))
      .map(b => b.id);
    if (ids.length) result.set(a.id, ids);
  }
  return result;
}
