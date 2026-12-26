import { isUtf8 } from "node:buffer";
import { posix, win32 } from "node:path";
import type { WslDistro } from "@hoa/contracts";

export function decodeWslOutput(buffer: Buffer): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString("utf16le");
  }

  // wsl.exe writes BOM-less UTF-16LE under redirection. ASCII line endings,
  // spaces and table padding also identify otherwise non-ASCII WSL output.
  const hasWideCharacter = buffer.some((byte, index) =>
    index % 2 === 0 && byte > 0 && byte < 0x80 && buffer[index + 1] === 0,
  );
  const wide = hasWideCharacter || (buffer.length % 2 === 0 && !isUtf8(buffer));
  return buffer.toString(wide ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

export function parseWslDistroList(rawOutput: string): WslDistro[] {
  const distros: WslDistro[] = [];
  for (const line of rawOutput.replace(/[\uFEFF\0]/g, "").split(/\r?\n/)) {
    // The WSL table separates columns with padding. Read its last two
    // columns from the right so names and localized states may contain spaces.
    const row = line.trim();
    const match = /^(\*\s*)?(.+?)\s{2,}(\S.*?)\s+([12])$/.exec(row)
      ?? /^(\*\s*)?(.+?)\s+(\S+)\s+([12])$/.exec(row);
    if (!match) continue;
    const [, marker, name, state, version] = match;
    distros.push({ name: name!.trim(), isDefault: Boolean(marker), state: state!.trim(), version: version === "1" ? 1 : 2 });
  }
  return distros;
}

export function uncPathToLinuxPath(uncPath: string, expectedDistro?: string | null): string | null {
  if (uncPath.includes("\0")) return null;
  const match = /^[\\/]{2}(?:wsl\.localhost|wsl\$)[\\/]([^\\/]+)(?:[\\/](.*))?$/is.exec(uncPath);
  if (!match) return null;
  const [, distro, suffix] = match;
  if (expectedDistro != null && distro!.toLowerCase() !== expectedDistro.toLowerCase()) return null;
  const parts = (suffix ?? "").split(/[\\/]+/).filter(Boolean);
  if (parts.some((part) => part === "." || part === "..")) return null;
  return "/" + parts.join("/");
}

export function linuxPathToUncPath(linuxPath: string, distro: string): string {
  if (!linuxPath.startsWith("/") || /[\\\0]/.test(linuxPath) ||
      linuxPath.split("/").some((part) => part === "." || part === "..")) {
    throw new TypeError("Expected an absolute Linux path representable as a WSL UNC path");
  }
  if (!distro || /[\\/\0]/.test(distro) || distro === "." || distro === "..") {
    throw new TypeError("Invalid WSL distro name");
  }
  const suffix = linuxPath.split("/").filter(Boolean).join("\\");
  return `\\\\wsl.localhost\\${distro}${suffix ? "\\" + suffix : ""}`;
}

export function linuxPathToWindowsHostPath(linuxPath: string, distro: string, homeDir?: string): string {
  const expandHome = homeDir?.startsWith("/") && (linuxPath === "~" || linuxPath.startsWith("~/"));
  const path = expandHome ? homeDir + linuxPath.slice(1) : linuxPath;
  if (path.includes("\0") || path.split(/[\\/]/).includes("..")) throw new TypeError("Invalid path");
  if (isWindowsDrivePath(path) || path.startsWith("\\\\")) return win32.normalize(path);
  if (!path.startsWith("/") || path.includes("\\")) throw new TypeError("Expected an absolute Linux or Windows path");
  const normalized = posix.normalize(path);
  return linuxPathToUncPath(normalized, distro);
}

function withoutWin32Prefix(path: string): string {
  return path.replace(/^\\\\[?.]\\(?=[A-Z]:[\\/])/i, "");
}

export function isWindowsDrivePath(p: string): boolean {
  return /^[A-Z]:[\\/]/i.test(withoutWin32Prefix(p)) && !p.includes("\0");
}

export function normalizeWindowsPathForWslpath(p: string): string {
  return withoutWin32Prefix(p).replace(/\\/g, "/");
}
