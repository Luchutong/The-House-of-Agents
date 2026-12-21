import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const manifestName = "manifest.sha256.json";
const readyName = ".ready";
type Manifest = { directories: string[]; files: Array<{ path: string; sha256: string }> };

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path)) hash.update(bytes);
  return hash.digest("hex");
}

async function makeManifest(root: string, staged = false): Promise<string> {
  if (!(await lstat(root)).isDirectory()) throw new Error(`Server bundle is not a directory: ${root}`);
  const manifest: Manifest = { directories: [], files: [] };

  async function visit(parent: string): Promise<void> {
    const names = (await readdir(join(root, parent))).sort();
    for (const name of names) {
      const path = parent ? parent + "/" + name : name;
      if (!parent && [manifestName, readyName].includes(name.toLowerCase())) {
        if (staged && [manifestName, readyName].includes(name)) continue;
        throw new Error(`Reserved server bundle file: ${name}`);
      }
      const absolute = join(root, path);
      const stat = await lstat(absolute);
      if (stat.isDirectory()) {
        manifest.directories.push(path);
        await visit(path);
      } else if (stat.isFile()) {
        manifest.files.push({ path, sha256: await hashFile(absolute) });
      } else {
        throw new Error(`Unsupported server bundle entry: ${path}`);
      }
    }
  }

  await visit("");
  return JSON.stringify(manifest) + "\n";
}

async function verifyTree(path: string, manifest: string, ready: string): Promise<void> {
  const actual = await makeManifest(path, true);
  for (const name of [manifestName, readyName]) {
    if (!(await lstat(join(path, name))).isFile()) throw new Error(`Invalid server tree metadata: ${name}`);
  }
  if (actual !== manifest ||
      await readFile(join(path, manifestName), "utf8") !== manifest ||
      await readFile(join(path, readyName), "utf8") !== ready) {
    throw new Error(`Server tree failed SHA-256 verification: ${path}`);
  }
}

async function publishCurrent(root: string, versionPath: string): Promise<void> {
  const current = join(root, "current");
  const existing = await readlink(current).catch((error: unknown) => {
    if (!isMissing(error)) throw error;
    return null;
  });
  if (existing !== null && resolve(root, existing) === versionPath) return;

  const temporary = join(root, ".current-" + randomUUID());
  const windows = process.platform === "win32";
  await symlink(windows ? versionPath : versionPath.slice(root.length + 1), temporary, windows ? "junction" : "dir");
  try {
    try {
      await rename(temporary, current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!windows || existing === null || !["EEXIST", "EPERM", "EACCES"].includes(code ?? "")) throw error;
      // Windows may refuse to replace a directory junction with rename.
      const previous = temporary + "-previous";
      await rename(current, previous);
      try {
        await rename(temporary, current);
      } catch (publishError) {
        await rename(previous, current);
        throw publishError;
      }
      await rm(previous);
    }
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Stage a self-contained server distribution and return its immutable version directory. */
export async function prepareLocalServerTree(sourceDir: string, stateDir: string, version: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(version) || version.toLowerCase() === "current" || version.endsWith(".") ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(version)) {
    throw new TypeError("Invalid server bundle version");
  }
  const source = resolve(sourceDir);
  const root = resolve(stateDir, "wsl-server-tree");
  const destination = join(root, version);
  const manifest = await makeManifest(source);
  const ready = createHash("sha256").update(manifest).digest("hex") + "\n";
  await mkdir(root, { recursive: true });
  if (await lstat(destination).then(() => true, (error: unknown) => {
    if (!isMissing(error)) throw error;
    return false;
  })) {
    await verifyTree(destination, manifest, ready);
  } else {
    const temporary = await mkdtemp(join(root, ".staging-"));
    try {
      const entries = JSON.parse(manifest) as Manifest;
      for (const directory of entries.directories) await mkdir(join(temporary, directory), { recursive: true });
      for (const file of entries.files) {
        await copyFile(join(source, file.path), join(temporary, file.path));
      }
      if (await makeManifest(temporary) !== manifest) throw new Error("Server bundle changed during staging");
      await writeFile(join(temporary, manifestName), manifest, { flag: "wx" });
      await writeFile(join(temporary, readyName), ready, { flag: "wx" });
      try {
        await rename(temporary, destination);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(code ?? "")) throw error;
        await verifyTree(destination, manifest, ready);
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  await publishCurrent(root, destination);
  return destination;
}
