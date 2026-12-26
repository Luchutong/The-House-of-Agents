/*
 * File path detection, Markdown link resolution, and line-position parsing
 * ported from T3 Code (https://github.com/pingdotgg/t3code, MIT License, Copyright (c) 2026 T3 Tools Inc.)
 * and adapted for The House of Agents.
 */

export interface FilePathPosition {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  readonly endLine?: number;
}

export interface ResolvedFileLink {
  readonly rawPath: string;
  readonly resolvedPath: string;
  readonly workspaceRelativePath: string | null;
  readonly displayLabel: string;
  readonly line?: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly isDirectoryHint: boolean;
}

const POSITION_SUFFIX_CAPTURE_PATTERN = /:(\d+)(?::(\d+)|-(\d+))?$/;
const POSITION_HASH_PATTERN = /^#L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?$/i;
const INLINE_CODE_POSITION_PATTERN =
  /(?::\d+(?::\d+|-\d+)?|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/i;

const RELATIVE_PATH_PREFIX_PATTERN = /^(~\/|\.{1,2}\/)/;
const ESCAPED_CURRENCY_PATTERN = /^~?\\\$\d/;
const ROOT_ONLY_PATH_PATTERN = /^(?:~\/|\.{1,2}\/|\/|[A-Za-z]:[\\/]|\\\\)$/;
const INLINE_CODE_WHITESPACE_PATTERN = /\s/;
const PATH_SEPARATOR_PATTERN = /[\\/]/;
const ELIDED_PATH_SEGMENT_PATTERN = /(?:^|[\\/])(?:\.{3,}|…)(?:[\\/]|$)/;
const FILE_EXTENSION_PATTERN = /\.[A-Za-z0-9_-]+$/;
const ANY_FILE_EXTENSION_PATTERN = /\.[^./\\]+$/;
const VERSION_SUFFIX_PATTERN = /\d\.\d[^.]*$/;
const NUMERIC_DOTTED_PATTERN = /^\d+(?:\.\d+)+$/;
const DOTFILE_NAME_PATTERN = /^\.[\p{L}\p{N}][\p{L}\p{M}\p{N}_-]*$/u;
const EXTERNAL_SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/;

const SPACED_ABSOLUTE_PATH_ROOT_PATTERN = /^(?:\/|~\/|[A-Za-z]:[\\/]|\\\\)/;
const SPACED_PATH_BODY_PATTERN =
  /^(?:[\p{L}\p{M}\p{N}._$+@()[\]-]+(?: +(?!-+\p{L})[\p{L}\p{M}\p{N}._$+@()[\]-]+)*(?:[\\/]|$))+$/u;

const POSIX_FILE_ROOT_PREFIXES = [
  "/Users/",
  "/home/",
  "/tmp/",
  "/var/",
  "/etc/",
  "/opt/",
  "/mnt/",
  "/Volumes/",
  "/private/",
  "/root/",
  "/usr/",
  "/bin/",
  "/sbin/",
  "/lib/",
  "/lib64/",
  "/srv/",
  "/dev/",
  "/proc/",
  "/sys/",
  "/run/",
  "/boot/",
  "/media/",
  "/workspace/",
  "/workspaces/",
] as const;

const EXTENSIONLESS_FILE_NAMES: ReadonlySet<string> = new Set([
  "Makefile",
  "makefile",
  "GNUmakefile",
  "Dockerfile",
  "Containerfile",
  "Justfile",
  "justfile",
  "Rakefile",
  "Gemfile",
  "Procfile",
  "Brewfile",
  "Caddyfile",
  "Vagrantfile",
  "Jenkinsfile",
  "Podfile",
  "Fastfile",
  "Appfile",
  "Pipfile",
  "Tiltfile",
  "Earthfile",
  "Snakefile",
  "Dangerfile",
  "Guardfile",
  "Capfile",
  "Cartfile",
  "Berksfile",
  "BUILD",
  "WORKSPACE",
  "LICENSE",
  "LICENCE",
  "COPYING",
  "NOTICE",
  "AUTHORS",
  "CONTRIBUTORS",
  "CHANGELOG",
  "README",
  "CODEOWNERS",
]);

const GENERIC_HOSTNAME_TLDS = new Set([
  "com",
  "net",
  "org",
  "io",
  "dev",
  "app",
  "ai",
  "co",
  "edu",
  "gov",
  "mil",
  "info",
  "biz",
  "xyz",
  "me",
  "tv",
  "gg",
  "chat",
  "cloud",
  "site",
  "online",
  "tech",
  "store",
  "link",
]);

const SINGLE_LABEL_HOSTNAMES = new Set(["localhost"]);

const COUNTRY_HOSTNAME_TLDS = new Set([
  "uk", "de", "fr", "nl", "se", "no", "fi", "dk", "pl", "ch",
  "at", "be", "es", "it", "pt", "eu", "us", "ca", "au", "nz",
  "jp", "kr", "cn", "br", "ru", "mx", "ie", "cz", "tr", "sg",
  "hk", "cc",
]);

export function isWindowsDrivePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value);
}

export function isNetworkPath(value: string): boolean {
  return /^\\\\[^\\]/.test(value);
}

export function isWindowsAbsolutePath(value: string): boolean {
  return isWindowsDrivePath(value) || isNetworkPath(value);
}

export function isPosixAbsolutePath(value: string): boolean {
  return value.startsWith("/") && !value.startsWith("//");
}

export function isAbsolutePath(value: string): boolean {
  return isPosixAbsolutePath(value) || isWindowsAbsolutePath(value);
}

function stripSlashPrefixedWindowsDrive(path: string): string {
  return /^\/[A-Za-z]:[\\/]/.test(path) ? path.slice(1) : path;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function hasExtensionOrIsDotfile(basename: string): boolean {
  return FILE_EXTENSION_PATTERN.test(basename) || DOTFILE_NAME_PATTERN.test(basename);
}

function looksLikeHostname(segment: string, hasPosition: boolean): boolean {
  if (segment.startsWith(".")) return false;
  const lowered = segment.toLowerCase();
  if (SINGLE_LABEL_HOSTNAMES.has(lowered)) return true;
  if (NUMERIC_DOTTED_PATTERN.test(segment)) return true;
  const labels = lowered.split(".");
  const lastLabel = labels.at(-1);
  if (labels.length < 2 || lastLabel === undefined) return false;
  if (GENERIC_HOSTNAME_TLDS.has(lastLabel)) return true;
  return !hasPosition && COUNTRY_HOSTNAME_TLDS.has(lastLabel);
}

function isSpacedAbsoluteFilePath(text: string): boolean {
  const root = SPACED_ABSOLUTE_PATH_ROOT_PATTERN.exec(text)?.[0];
  if (root === undefined) return false;
  const body = text.slice(root.length).replace(INLINE_CODE_POSITION_PATTERN, "");
  if (!SPACED_PATH_BODY_PATTERN.test(body)) return false;
  const firstSpace = body.indexOf(" ");
  const foldersBeforeSpace = body.slice(0, firstSpace).split(PATH_SEPARATOR_PATTERN).slice(0, -1);
  if (foldersBeforeSpace.some(folder => folder === "bin" || folder === "sbin")) return false;
  const spaceInFolder = PATH_SEPARATOR_PATTERN.test(body.slice(firstSpace));
  if (root === "\\\\" && foldersBeforeSpace.length < (spaceInFolder ? 1 : 2)) return false;
  if (!spaceInFolder && root === "/" && !/^(?:Users|home)[\\/]/.test(body)) return false;
  if (PATH_SEPARATOR_PATTERN.test(body.at(-1) ?? "")) return true;
  const basename = body.split(PATH_SEPARATOR_PATTERN).at(-1) ?? "";
  return hasExtensionOrIsDotfile(basename) || EXTENSIONLESS_FILE_NAMES.has(basename);
}

export function splitFilePathPosition(rawPath: string, hash = ""): FilePathPosition {
  let path = rawPath;
  let effectiveHash = hash;
  if (!effectiveHash) {
    const hashIdx = path.search(/#L\d+/i);
    if (hashIdx > 0) {
      effectiveHash = path.slice(hashIdx);
      path = path.slice(0, hashIdx);
    }
  }
  const suffixMatch = path.match(POSITION_SUFFIX_CAPTURE_PATTERN);
  const match = suffixMatch ?? effectiveHash.match(POSITION_HASH_PATTERN);
  if (!match?.[1]) return { path };

  const line = Number.parseInt(match[1], 10);
  const column = match[2] === undefined ? undefined : Number.parseInt(match[2], 10);
  const endLine = match[3] === undefined ? undefined : Number.parseInt(match[3], 10);
  return {
    path: suffixMatch ? path.slice(0, -suffixMatch[0].length) : path,
    ...(line > 0 ? { line } : {}),
    ...(column !== undefined && column > 0 ? { column } : {}),
    ...(line > 0 && endLine !== undefined && endLine > line ? { endLine } : {}),
  };
}

export function parseFileUrlHref(href: string): { readonly path: string; readonly hash: string } | null {
  if (!href.trim().toLowerCase().startsWith("file:")) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol.toLowerCase() !== "file:") return null;
    const host = parsed.hostname.toLowerCase();
    const uncHostname = host === "localhost" ? "" : parsed.hostname;
    const rawPath = uncHostname
      ? `\\\\${uncHostname}${parsed.pathname.replaceAll("/", "\\")}`
      : parsed.pathname;
    if (!rawPath) return null;
    const decoded = safeDecodeURIComponent(rawPath);
    return { path: stripSlashPrefixedWindowsDrive(decoded), hash: parsed.hash };
  } catch {
    return null;
  }
}

/**
 * Classifies whether an inline code span (e.g. `/home/user/out.md`, `~/.config/app/token`,
 * `src/server.ts:42`) names a local file path. Strictly rejects API routes (`/api/ct/...`),
 * glob patterns (`api-*.js`), template strings (`/${...}`), host:port (`127.0.0.1:8080`),
 * and code expressions (`window.open(...)`, `request.delete`).
 */
export function inlineCodeFilePathCandidate(codeText: string): string | null {
  const trimmed = codeText.trim();
  if (trimmed.length === 0 || trimmed.includes("`") || /[<>*"|{}]/.test(trimmed)) return null;
  if (/^\S*:\/\//.test(trimmed)) return null;
  if (INLINE_CODE_WHITESPACE_PATTERN.test(trimmed) && !isSpacedAbsoluteFilePath(trimmed)) {
    return null;
  }
  if (ESCAPED_CURRENCY_PATTERN.test(trimmed)) return null;

  const candidate = isWindowsAbsolutePath(trimmed) ? trimmed : trimmed.replaceAll("\\", "/");
  const position = INLINE_CODE_POSITION_PATTERN.exec(candidate)?.[0];
  const hasPosition = position !== undefined;
  const withoutPosition = candidate.replace(INLINE_CODE_POSITION_PATTERN, "");

  if (/[#?]/.test(withoutPosition)) return null;
  if (/^\$[A-Z_][A-Z0-9_]*\//.test(candidate)) return null;
  if (!hasPosition && !PATH_SEPARATOR_PATTERN.test(candidate)) return null;
  if (ELIDED_PATH_SEGMENT_PATTERN.test(withoutPosition)) return null;
  if (ROOT_ONLY_PATH_PATTERN.test(withoutPosition)) return null;

  // Root-anchored POSIX path: MUST sit under a real filesystem prefix (not an HTTP API route like /api/ct/... or /config.json).
  if (candidate.startsWith("/")) {
    const matchesKnownRoot = POSIX_FILE_ROOT_PREFIXES.some(prefix => withoutPosition.startsWith(prefix));
    if (!matchesKnownRoot) return null;
    return candidate;
  }

  const hasExplicitPathShape =
    RELATIVE_PATH_PREFIX_PATTERN.test(candidate) || isWindowsAbsolutePath(candidate);
  if (hasExplicitPathShape) {
    return candidate;
  }

  // Relative path or basename:line
  if (withoutPosition.endsWith("/")) return null;
  const decodedPath = safeDecodeURIComponent(withoutPosition);
  if (/[&',!#%?]/.test(decodedPath)) return null;

  const firstSegment = withoutPosition.split("/", 1)[0] ?? withoutPosition;
  if (looksLikeHostname(firstSegment, hasPosition)) return null;

  const cleanPath = withoutPosition.replace(/[/\\]+$/, "");
  const lastSlash = Math.max(cleanPath.lastIndexOf("/"), cleanPath.lastIndexOf("\\"));
  const basename = lastSlash >= 0 ? cleanPath.slice(lastSlash + 1) : cleanPath;
  if (!basename || VERSION_SUFFIX_PATTERN.test(basename)) return null;

  if (!hasExtensionOrIsDotfile(basename)) {
    if (!hasPosition) return EXTENSIONLESS_FILE_NAMES.has(basename) ? candidate : null;
    if (
      withoutPosition.includes("/") &&
      !ANY_FILE_EXTENSION_PATTERN.test(basename) &&
      !EXTENSIONLESS_FILE_NAMES.has(basename)
    ) {
      return null;
    }
  }
  return candidate;
}

function inferHomeFromCwd(cwd: string | undefined): string | undefined {
  if (!cwd) return undefined;
  const posixHome = cwd.match(/^\/(?:home|Users)\/([^/]+)/);
  if (posixHome?.[0]) return posixHome[0];
  if (cwd === "/root" || cwd.startsWith("/root/")) return "/root";
  return undefined;
}

function normalizePosixPath(input: string): string {
  const isAbs = input.startsWith("/");
  const parts = input.split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out.at(-1) !== "..") out.pop();
      else if (!isAbs) out.push("..");
    } else {
      out.push(part);
    }
  }
  return (isAbs ? "/" : "") + out.join("/");
}

export function workspaceRelativePathOf(resolvedPath: string, workspaceRoot: string | undefined): string | null {
  if (!workspaceRoot) return null;
  const cleanRoot = normalizePosixPath(workspaceRoot).replace(/\/+$/, "");
  const cleanTarget = normalizePosixPath(resolvedPath).replace(/\/+$/, "");
  if (cleanTarget === cleanRoot) return "";
  if (cleanTarget.startsWith(`${cleanRoot}/`)) {
    return cleanTarget.slice(cleanRoot.length + 1);
  }
  return null;
}

export function fileBasename(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const idx = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned;
}

export function formatFileLinkLabel(
  path: string,
  line?: number,
  endLine?: number,
  column?: number,
): string {
  const base = fileBasename(path) || path;
  if (!line) return base;
  if (endLine && endLine > line) return `${base}:${line}-${endLine}`;
  if (column) return `${base}:${line}:${column}`;
  return `${base}:${line}`;
}

export function resolveFileLinkTarget(
  rawPathWithPosition: string,
  options: {
    workspaceRoot?: string;
    homeDir?: string;
    hash?: string;
  },
): ResolvedFileLink | null {
  const pos = splitFilePathPosition(rawPathWithPosition.trim(), options.hash ?? "");
  const raw = pos.path.trim();
  if (!raw || raw.includes("\0")) return null;

  const isDirectoryHint = raw.endsWith("/") || raw.endsWith("\\");
  let resolvedPath = raw;

  if (raw === "~" || raw.startsWith("~/")) {
    const home = options.homeDir || inferHomeFromCwd(options.workspaceRoot);
    if (home) {
      const rest = raw === "~" ? "" : raw.slice(2);
      resolvedPath = normalizePosixPath(`${home.replace(/\/+$/, "")}/${rest}`);
    }
  } else if (isPosixAbsolutePath(raw)) {
    resolvedPath = normalizePosixPath(raw);
  } else if (!isWindowsAbsolutePath(raw)) {
    if (!options.workspaceRoot) return null;
    resolvedPath = normalizePosixPath(`${options.workspaceRoot.replace(/\/+$/, "")}/${raw.replace(/^(?:\.\/)+/, "")}`);
  }

  const workspaceRelativePath = workspaceRelativePathOf(resolvedPath, options.workspaceRoot);
  return {
    rawPath: rawPathWithPosition,
    resolvedPath,
    workspaceRelativePath,
    displayLabel: formatFileLinkLabel(resolvedPath, pos.line, pos.endLine, pos.column),
    ...(pos.line !== undefined ? { line: pos.line } : {}),
    ...(pos.column !== undefined ? { column: pos.column } : {}),
    ...(pos.endLine !== undefined ? { endLine: pos.endLine } : {}),
    isDirectoryHint,
  };
}

/**
 * Classifies a Markdown link href (`[text](href)`):
 * - Returns `{ kind: "external", url }` for http(s) links.
 * - Returns `{ kind: "file", link }` for `file://`, absolute paths, `~/...`, or workspace-relative file paths.
 * - Returns `null` for anchors (`#section`), `mailto:`, or unsafe schemes (`javascript:`).
 */
export function classifyMarkdownHref(
  rawHref: string,
  options: { workspaceRoot?: string; homeDir?: string },
):
  | { kind: "external"; url: string }
  | { kind: "file"; link: ResolvedFileLink }
  | null {
  const href = rawHref.trim();
  if (!href || href.startsWith("#")) return null;

  const fileUrl = parseFileUrlHref(href);
  if (fileUrl) {
    const link = resolveFileLinkTarget(fileUrl.path, { ...options, hash: fileUrl.hash });
    return link ? { kind: "file", link } : null;
  }

  const hasPositionSuffix =
    !href.includes("://") && POSITION_SUFFIX_CAPTURE_PATTERN.test(href);
  const schemeMatch = hasPositionSuffix ? null : EXTERNAL_SCHEME_PATTERN.exec(href);
  if (schemeMatch && !isWindowsDrivePath(href)) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme === "http" || scheme === "https") {
      return { kind: "external", url: href };
    }
    return null;
  }

  // Strip query string if present on relative/local paths; keep #L... hash
  const hashIdx = href.indexOf("#");
  const hash = hashIdx >= 0 ? href.slice(hashIdx) : "";
  const pathPart = safeDecodeURIComponent(hashIdx >= 0 ? href.slice(0, hashIdx) : href);
  if (!pathPart || pathPart.includes("?")) return null;

  // Must look like a file path (absolute, ~/, ./, ../, has slash, or has extension/position)
  const looksLikeFile =
    isAbsolutePath(pathPart) ||
    pathPart.startsWith("~/") ||
    pathPart.startsWith("./") ||
    pathPart.startsWith("../") ||
    pathPart.includes("/") ||
    hasExtensionOrIsDotfile(splitFilePathPosition(pathPart, hash).path) ||
    EXTENSIONLESS_FILE_NAMES.has(splitFilePathPosition(pathPart, hash).path);
  if (!looksLikeFile) return null;

  const link = resolveFileLinkTarget(pathPart, { ...options, hash });
  return link ? { kind: "file", link } : null;
}
