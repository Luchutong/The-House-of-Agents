import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const repoRoot = resolve(desktopDir, "../..");
const distDir = join(desktopDir, "dist");
const releaseDir = join(desktopDir, "release");
const appDir = join(releaseDir, "The House of Agents-win32-x64");
const rootPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const version = process.env.HOA_RELEASE_VERSION ?? rootPkg.version ?? "0.1.0";

const nsisTag = "nsis-3.0.4.1";
const nsisArchiveName = `${nsisTag}.7z`;
const installerOutPath = join(releaseDir, `The-House-of-Agents-Setup-${version}-x64.exe`);
const portableZipPath = join(releaseDir, `The-House-of-Agents-${version}-win32-x64-portable.zip`);
const checksumsPath = join(releaseDir, `SHA256SUMS-${version}.txt`);
const nsiScriptPath = join(releaseDir, "installer.nsi");

if (!existsSync(join(appDir, "The House of Agents.exe"))) {
  throw new Error(`Missing packaged Windows app in ${appDir}. Run "pnpm --filter @hoa/desktop package:win" first.`);
}
if (!existsSync(join(distDir, "icon.ico"))) {
  throw new Error(`Missing icon at ${join(distDir, "icon.ico")}. Run "pnpm build" first.`);
}

async function computeDirSizeKb(dir) {
  let bytes = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) bytes += (await computeDirSizeKb(full)) * 1024;
    else if (entry.isFile()) bytes += statSync(full).size;
  }
  return Math.ceil(bytes / 1024);
}

async function resolveMakensis() {
  try {
    const found = execFileSync("which", ["makensis"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (found) return { bin: found, env: process.env };
  } catch {
    // Fall back to cached electron-builder-binaries NSIS toolchain.
  }

  const cacheBase = join(homedir(), ".cache", "hoa-nsis", nsisTag);
  const binPath = process.platform === "darwin"
    ? join(cacheBase, "mac", "makensis")
    : process.platform === "win32"
      ? join(cacheBase, "Bin", "makensis.exe")
      : join(cacheBase, "linux", "makensis");

  if (!existsSync(binPath)) {
    await mkdir(cacheBase, { recursive: true });
    const archivePath = join(cacheBase, "..", nsisArchiveName);
    if (!existsSync(archivePath)) {
      const url = `https://github.com/electron-userland/electron-builder-binaries/releases/download/${nsisTag}/${nsisArchiveName}`;
      console.log(`Downloading ${url}...`);
      execFileSync("curl", ["-fL", "-o", archivePath, url], { stdio: "inherit" });
    }
    execFileSync("7z", ["x", "-y", `-o${cacheBase}`, archivePath], { stdio: "inherit" });
    if (process.platform !== "win32" && existsSync(binPath)) {
      await chmod(binPath, 0o755);
    }
  }

  if (!existsSync(binPath)) {
    throw new Error(`Unable to locate makensis binary at ${binPath}`);
  }
  return {
    bin: binPath,
    env: { ...process.env, NSISDIR: cacheBase },
  };
}

function nsisEscape(value) {
  return value.replaceAll('"', '$\\"');
}

const installedSizeKb = await computeDirSizeKb(appDir);
const iconPath = join(distDir, "icon.ico");
const nsiSource = `
Unicode True
!include "MUI2.nsh"
!include "x64.nsh"

!define APP_NAME "The House of Agents"
!define APP_VERSION "${version}"
!define APP_PUBLISHER "The House of Agents"
!define APP_EXE "The House of Agents.exe"
!define APP_REG_KEY "Software\\The House of Agents"
!define UNINSTALL_REG_KEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\TheHouseOfAgents"

Name "\${APP_NAME} \${APP_VERSION}"
OutFile "${nsisEscape(installerOutPath)}"
InstallDir "$LOCALAPPDATA\\Programs\\\${APP_NAME}"
InstallDirRegKey HKCU "\${APP_REG_KEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!define MUI_ABORTWARNING
!define MUI_ICON "${nsisEscape(iconPath)}"
!define MUI_UNICON "${nsisEscape(iconPath)}"
!define MUI_FINISHPAGE_RUN "$INSTDIR\\\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 \${APP_NAME}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  \${IfNot} \${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "\${APP_NAME} 仅支持 64 位 Windows (x64)。"
    Abort
  \${EndIf}
FunctionEnd

Section "Install"
  SetOutPath "$INSTDIR"

  ; Gracefully ask any running instance to exit before replacing binaries.
  nsExec::ExecToStack 'taskkill /IM "\${APP_EXE}" /F'
  Sleep 500

  File /r "${nsisEscape(appDir)}/*"

  WriteUninstaller "$INSTDIR\\Uninstall \${APP_NAME}.exe"

  ; Start Menu & Desktop shortcuts
  CreateDirectory "$SMPROGRAMS\\\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\\\${APP_NAME}\\\${APP_NAME}.lnk" "$INSTDIR\\\${APP_EXE}" "" "$INSTDIR\\icon.ico" 0
  CreateShortCut "$SMPROGRAMS\\\${APP_NAME}\\卸载 \${APP_NAME}.lnk" "$INSTDIR\\Uninstall \${APP_NAME}.exe" "" "$INSTDIR\\icon.ico" 0
  CreateShortCut "$DESKTOP\\\${APP_NAME}.lnk" "$INSTDIR\\\${APP_EXE}" "" "$INSTDIR\\icon.ico" 0

  ; Per-user install & Add/Remove Programs metadata
  WriteRegStr HKCU "\${APP_REG_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "\${APP_REG_KEY}" "Version" "\${APP_VERSION}"
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "DisplayName" "\${APP_NAME}"
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "DisplayVersion" "\${APP_VERSION}"
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "Publisher" "\${APP_PUBLISHER}"
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "DisplayIcon" "$INSTDIR\\icon.ico"
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "UninstallString" '"$INSTDIR\\Uninstall \${APP_NAME}.exe"'
  WriteRegStr HKCU "\${UNINSTALL_REG_KEY}" "QuietUninstallString" '"$INSTDIR\\Uninstall \${APP_NAME}.exe" /S'
  WriteRegDWORD HKCU "\${UNINSTALL_REG_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "\${UNINSTALL_REG_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "\${UNINSTALL_REG_KEY}" "EstimatedSize" ${installedSizeKb}
SectionEnd

Section "Uninstall"
  nsExec::ExecToStack 'taskkill /IM "\${APP_EXE}" /F'
  Sleep 500

  Delete "$DESKTOP\\\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\\\${APP_NAME}"
  RMDir /r "$INSTDIR"

  DeleteRegKey HKCU "\${UNINSTALL_REG_KEY}"
  DeleteRegKey HKCU "\${APP_REG_KEY}"
SectionEnd
`.trimStart();

await rm(installerOutPath, { force: true });
await rm(portableZipPath, { force: true });
await writeFile(nsiScriptPath, nsiSource, "utf8");

const { bin, env } = await resolveMakensis();
console.log(`Building Windows installer with ${bin}...`);
execFileSync(bin, ["-V3", nsiScriptPath], { stdio: "inherit", env });

console.log(`Building portable Windows zip archive...`);
execFileSync("zip", ["-rq", portableZipPath, "The House of Agents-win32-x64"], {
  cwd: releaseDir,
  stdio: "inherit",
});

function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

const checksumLines = [
  `${sha256File(installerOutPath)}  The-House-of-Agents-Setup-${version}-x64.exe`,
  `${sha256File(portableZipPath)}  The-House-of-Agents-${version}-win32-x64-portable.zip`,
];
await writeFile(checksumsPath, checksumLines.join("\n") + "\n", "utf8");

console.log(`Built Windows release artifacts successfully:
  Installer: ${installerOutPath}
  Portable:  ${portableZipPath}
  Checksums: ${checksumsPath}`);
