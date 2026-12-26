import type {
  FsBrowseResponse,
  FsFileContentResponse,
  FsMkdirResponse,
  FsShortcut,
  WorkspaceFileContentResponse,
  WorkspaceFileListResponse,
} from "@hoa/contracts";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, constants, existsSync, fstatSync, mkdirSync, opendirSync, openSync, readSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isWslEnvironment } from "./envInspector.js";
import { invalid, missing, ServerError } from "./errors.js";

const execFileAsync = promisify(execFile);

function within(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

export function resolveContainedPath(rootPath: string, relativePath: string): string {
  if (isAbsolute(relativePath) || relativePath.includes("\0") || relativePath.split(sep).includes("..")) {
    throw new ServerError(403, "PATH_OUTSIDE_ROOT", "Path is outside the workspace");
  }
  const root = realpathSync.native(rootPath);
  const target = realpathSync.native(resolve(root, relativePath));
  if (!within(root, target)) throw new ServerError(403, "PATH_OUTSIDE_ROOT", "Path is outside the workspace");
  return target;
}

function withWorkspaceFile<T>(root: string, relativePath: string, directory: boolean, read: (fd: number, path: string) => T): T {
  const target = resolveContainedPath(root, relativePath);
  if (!directory && !statSync(target).isFile()) invalid("Expected a regular file");
  const fd = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    | (directory ? constants.O_DIRECTORY : 0));
  try {
    // Linux exposes the opened inode here, so an intermediate symlink swap cannot redirect a read.
    const path = process.platform === "linux" ? `/proc/self/fd/${fd}` : target;
    if (!within(root, realpathSync.native(path))) {
      throw new ServerError(403, "PATH_OUTSIDE_ROOT", "Path is outside the workspace");
    }
    return read(fd, path);
  } finally {
    closeSync(fd);
  }
}

export function listWorkspaceFiles(rootPath: string, relativePath = ""): WorkspaceFileListResponse {
  const root = realpathSync.native(rootPath);
  const entries = withWorkspaceFile(root, relativePath, true, (_, path) => readdirSync(path).flatMap(name => {
    const entry = join(relativePath, name);
    try {
      const target = realpathSync.native(join(path, name));
      if (!within(root, target)) return [];
      const info = statSync(target);
      if (!info.isDirectory() && !info.isFile()) return [];
      return [{ name, relativePath: entry, isDirectory: info.isDirectory(), size: info.size,
        modifiedAt: info.mtime.toISOString() }];
    } catch (error) {
      if (["ENOENT", "ELOOP", "EACCES", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
      throw error;
    }
  }));
  entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
  return { rootPath, relativePath, entries };
}

const ignoredSearchDirectories = new Set([".git", "node_modules", ".venv", "dist", "build", "__pycache__", ".next", "target"]);

function isSubsequence(query: string, path: string): boolean {
  let index = 0;
  for (let offset = 0; offset < path.length && index < query.length; offset++) {
    if (query[index] === path[offset]) index++;
  }
  return index === query.length;
}

export function searchWorkspaceFiles(rootPath: string, query: string, limit = 40): { files: string[] } {
  if (!Number.isSafeInteger(limit) || limit < 0) invalid("Invalid file search limit");
  if (!limit) return { files: [] };
  const root = realpathSync.native(rootPath);
  const needle = query.trim().toLowerCase();
  const queue = [{ path: "", depth: 0 }];
  const matches: { path: string; rank: number; depth: number }[] = [];
  let remaining = 1500;
  for (let index = 0; index < queue.length && remaining > 0; index++) {
    const current = queue[index]!;
    try {
      withWorkspaceFile(root, current.path, true, (_, path) => {
        const directory = opendirSync(path);
        try {
          while (remaining > 0) {
            const entry = directory.readSync();
            if (!entry) break;
            remaining--;
            const relativePath = join(current.path, entry.name);
            if (entry.isDirectory() && current.depth < 6 && !ignoredSearchDirectories.has(entry.name)) {
              queue.push({ path: relativePath, depth: current.depth + 1 });
            }
            if (!entry.isFile()) continue;
            const basename = entry.name.toLowerCase();
            const candidate = relativePath.toLowerCase();
            const rank = basename.startsWith(needle) ? 0 : basename.includes(needle) ? 1 : candidate.includes(needle) ? 2 : 3;
            if (rank < 3 || isSubsequence(needle, candidate)) matches.push({ path: relativePath, rank, depth: current.depth });
          }
        } finally {
          directory.closeSync();
        }
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!current.path || !["ENOENT", "ELOOP", "EACCES", "EPERM", "ENOTDIR", "PATH_OUTSIDE_ROOT"].includes(code)) throw error;
    }
  }
  matches.sort((a, b) => a.rank - b.rank || a.depth - b.depth || a.path.localeCompare(b.path));
  return { files: matches.slice(0, limit).map(match => match.path) };
}

export function readWorkspaceFileContent(
  rootPath: string, relativePath: string, maxBytes = 256 * 1024,
): WorkspaceFileContentResponse {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) invalid("Invalid file preview size");
  const root = realpathSync.native(rootPath);
  return withWorkspaceFile(root, relativePath, false, fd => ({ relativePath, ...readFilePreview(fd, maxBytes) }));
}

function readFilePreview(fd: number, maxBytes: number): Omit<FsFileContentResponse, "path"> {
  const info = fstatSync(fd);
  if (!info.isFile()) invalid("Expected a regular file");
  const buffer = Buffer.alloc(Math.min(maxBytes, info.size));
  let bytes = 0;
  while (bytes < buffer.length) {
    const n = readSync(fd, buffer, bytes, buffer.length - bytes, null);
    if (!n) break;
    bytes += n;
  }
  const preview = buffer.subarray(0, bytes);
  const binary = preview.includes(0);
  const truncated = fstatSync(fd).size > bytes;
  return { size: info.size, binary, truncated,
    content: binary ? "" : new TextDecoder().decode(preview, { stream: truncated }) };
}

function localPathError(error: unknown): never {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT") missing("File or directory");
  if (code === "ENOTDIR" || code === "EISDIR" || code === "EINVAL" || code === "ENAMETOOLONG") invalid("Invalid local path");
  if (code === "EACCES" || code === "EPERM" || code === "ELOOP") {
    throw new ServerError(403, "FORBIDDEN", "The requested resource cannot be accessed");
  }
  throw error;
}

function resolveLocalPath(requestedPath: string) {
  if (typeof requestedPath !== "string" || !requestedPath.trim() || requestedPath.includes("\0")) invalid("Invalid local path");
  const expanded = requestedPath === "~" ? homedir() : requestedPath.startsWith("~/")
    ? join(homedir(), requestedPath.slice(2)) : requestedPath;
  try {
    const path = realpathSync.native(expanded);
    return { path, info: statSync(path) };
  } catch (error) {
    localPathError(error);
  }
}

export function readLocalFileContent(requestedPath: string, maxBytes = 256 * 1024): FsFileContentResponse {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) invalid("Invalid file preview size");
  const { path, info } = resolveLocalPath(requestedPath);
  if (!info.isFile()) invalid("Expected a regular file");
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      return { path, ...readFilePreview(fd, maxBytes) };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    localPathError(error);
  }
}

export async function revealLocalPath(requestedPath: string, openDirectory = false): Promise<void> {
  const { path, info } = resolveLocalPath(requestedPath);
  const isDir = info.isDirectory();
  let command: string;
  let args: string[];
  if (isWslEnvironment()) {
    const { stdout } = await execFileAsync("wslpath", ["-w", path], { timeout: 5_000 });
    const winPath = stdout.replace(/\r?\n$/, "");
    if (!winPath) throw new ServerError(502, "PATH_TRANSLATION_FAILED", "Could not translate the path for Windows Explorer");
    command = "explorer.exe";
    args = openDirectory && isDir ? [winPath] : ["/select," + winPath];
  } else if (process.platform === "linux") {
    command = "xdg-open";
    args = [isDir ? path : dirname(path)];
  } else if (process.platform === "darwin") {
    command = "open";
    args = openDirectory && isDir ? [path] : ["-R", path];
  } else if (process.platform === "win32") {
    command = "explorer.exe";
    args = openDirectory && isDir ? [path] : ["/select," + path];
  } else {
    throw new ServerError(501, "UNSUPPORTED_PLATFORM", "Revealing local paths is unavailable on this platform");
  }
  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.unref();
  try {
    await once(child, "spawn");
  } catch {
    throw new ServerError(502, "FILE_REVEAL_FAILED", "Could not launch the system file browser");
  }
}

function expandLinuxPath(rawPath: string | undefined, home: string): string {
  const trimmed = (rawPath ?? "").trim();
  if (!trimmed || trimmed === "~") return home;
  if (trimmed.startsWith("~/")) return resolve(home, trimmed.slice(2));
  if (trimmed.includes("\0")) invalid("Invalid directory path");
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(home, trimmed);
}

export function browseLinuxDirectory(requestedPath?: string, showHidden = false): FsBrowseResponse {
  const homePath = realpathSync.native(homedir());
  const target = expandLinuxPath(requestedPath, homePath);
  const currentPath = realpathSync.native(target);
  if (!statSync(currentPath).isDirectory()) invalid("Selected path is not a directory");

  const entries = readdirSync(currentPath).flatMap(name => {
    const isHidden = name.startsWith(".");
    if (isHidden && !showHidden) return [];
    const full = join(currentPath, name);
    try {
      const info = statSync(full);
      if (!info.isDirectory()) return [];
      return [{ name, path: full, isHidden }];
    } catch {
      return [];
    }
  });
  entries.sort((a, b) => Number(a.isHidden) - Number(b.isHidden) || a.name.localeCompare(b.name));

  const parent = dirname(currentPath);
  const parentPath = parent !== currentPath ? parent : null;

  const candidateShortcuts: FsShortcut[] = [
    { label: "主目录 (~)", path: homePath },
    { label: "根目录 (/)", path: "/" },
    { label: "临时目录 (/tmp)", path: "/tmp" },
    { label: "Windows C:", path: "/mnt/c" },
    { label: "Windows D:", path: "/mnt/d" },
  ];
  const shortcuts = candidateShortcuts.filter(item => {
    try {
      return existsSync(item.path) && statSync(item.path).isDirectory();
    } catch {
      return false;
    }
  });

  return { currentPath, parentPath, homePath, shortcuts, entries };
}

export function createLinuxDirectory(parentPath: string, name: string): FsMkdirResponse {
  const trimmedName = name.trim();
  if (!trimmedName || trimmedName === "." || trimmedName === ".." || /[\\/\0]/.test(trimmedName)) {
    invalid("Folder name must be a single valid directory name");
  }
  const homePath = realpathSync.native(homedir());
  const base = realpathSync.native(expandLinuxPath(parentPath, homePath));
  if (!statSync(base).isDirectory()) invalid("Parent path is not a directory");
  const created = join(base, trimmedName);
  mkdirSync(created, { recursive: false });
  return { path: realpathSync.native(created) };
}
