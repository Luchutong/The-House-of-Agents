import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const electronBinary = require("electron");

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const extraArgs = [...process.argv.slice(2)];
if (process.platform === "linux" && !extraArgs.includes("--no-sandbox")) {
  try {
    const version = readFileSync("/proc/version", "utf8");
    if (/microsoft/i.test(version)) extraArgs.unshift("--no-sandbox");
  } catch {
    // ignore
  }
}

const child = spawn(electronBinary, [desktopDir, ...extraArgs], {
  stdio: "inherit",
  env,
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
