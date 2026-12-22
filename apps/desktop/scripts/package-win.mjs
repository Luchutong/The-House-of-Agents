import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const repoRoot = resolve(desktopDir, "../..");
const distDir = join(desktopDir, "dist");
const webDistDir = join(repoRoot, "apps/web/dist");
const serverBundleDir = join(distDir, "server-bundle");
const releaseDir = join(desktopDir, "release");
const outDir = join(releaseDir, "The House of Agents-win32-x64");
const electronVersion = process.env.HOA_ELECTRON_VERSION ?? "35.2.0";

for (const required of [
  join(distDir, "main.bundle.mjs"),
  join(distDir, "preload.cjs"),
  join(distDir, "icon.png"),
  join(distDir, "icon.ico"),
  join(distDir, "setup/index.html"),
  join(webDistDir, "index.html"),
  join(serverBundleDir, "bin.js"),
]) {
  if (!existsSync(required)) {
    throw new Error(`Missing required build artifact: ${required}. Run "pnpm build" first.`);
  }
}

async function findCachedWinZip() {
  const cacheRoot = process.env.ELECTRON_CACHE ?? join(homedir(), ".cache", "electron");
  const targetName = `electron-v${electronVersion}-win32-x64.zip`;
  if (!existsSync(cacheRoot)) return null;
  for (const entry of await readdir(cacheRoot, { withFileTypes: true })) {
    if (entry.isFile() && entry.name === targetName) return join(cacheRoot, entry.name);
    if (entry.isDirectory()) {
      const candidate = join(cacheRoot, entry.name, targetName);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function ensureWinZip() {
  const cached = await findCachedWinZip();
  if (cached) return cached;
  const cacheDir = join(homedir(), ".cache", "electron", "hoa");
  await mkdir(cacheDir, { recursive: true });
  const zipPath = join(cacheDir, `electron-v${electronVersion}-win32-x64.zip`);
  const mirror = (process.env.ELECTRON_MIRROR ?? "https://github.com/electron/electron/releases/download/").replace(/\/?$/, "/");
  const url = `${mirror}v${electronVersion}/electron-v${electronVersion}-win32-x64.zip`;
  console.log(`Downloading ${url}...`);
  execFileSync("curl", ["-fL", "-o", zipPath, url], { stdio: "inherit" });
  return zipPath;
}

function extractZip(zipPath, destDir) {
  try {
    execFileSync("unzip", ["-oq", zipPath, "-d", destDir], { stdio: "inherit" });
  } catch {
    execFileSync("python3", ["-m", "zipfile", "-e", zipPath, destDir], { stdio: "inherit" });
  }
}

const zipPath = await ensureWinZip();
await rm(outDir, { recursive: true, force: true });
await rm(join(releaseDir, ".staging-app"), { recursive: true, force: true });
await rm(join(releaseDir, ".staging-resources"), { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

extractZip(zipPath, outDir);

// Rename electron.exe -> The House of Agents.exe & remove default_app.asar
await rename(join(outDir, "electron.exe"), join(outDir, "The House of Agents.exe"));
await rm(join(outDir, "resources", "default_app.asar"), { force: true });

// Populate resources/app (clean, symlink-free Electron main + preload + setup)
const appDir = join(outDir, "resources", "app");
await mkdir(join(appDir, "dist"), { recursive: true });
await cp(join(distDir, "main.bundle.mjs"), join(appDir, "dist/main.bundle.mjs"));
await cp(join(distDir, "preload.cjs"), join(appDir, "dist/preload.cjs"));
await cp(join(distDir, "icon.png"), join(appDir, "dist/icon.png"));
await cp(join(distDir, "icon.ico"), join(appDir, "dist/icon.ico"));
await cp(join(distDir, "icon.ico"), join(outDir, "icon.ico"));
await cp(join(distDir, "setup"), join(appDir, "dist/setup"), { recursive: true });
await writeFile(
  join(appDir, "package.json"),
  JSON.stringify(
    {
      name: "the-house-of-agents",
      productName: "The House of Agents",
      version: "0.1.0",
      private: true,
      type: "module",
      main: "./dist/main.bundle.mjs",
    },
    null,
    2,
  ) + "\n",
);

// Populate resources/server (zero-dependency WSL2 backend bundle) and resources/web (built UI)
await cp(serverBundleDir, join(outDir, "resources", "server"), { recursive: true });
await cp(webDistDir, join(outDir, "resources", "web"), { recursive: true });

console.log(`Packaged Windows x64 desktop app successfully:\n  ${join(outDir, "The House of Agents.exe")}`);
