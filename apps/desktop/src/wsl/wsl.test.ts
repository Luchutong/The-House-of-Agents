import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readlink, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import { get } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildWslServerLaunchArgs, DesktopWslEnvironment, wslHostEnvironment, type WslExecRunner,
} from "./DesktopWslEnvironment.js";
import { prepareLocalServerTree } from "./DesktopWslServerTree.js";
import { createReadinessProof, DesktopWslBackend, findFreeLoopbackPort, verifyReadinessProof } from "./DesktopWslBackend.js";
import {
  decodeWslOutput, isWindowsDrivePath, linuxPathToUncPath, linuxPathToWindowsHostPath, normalizeWindowsPathForWslpath,
  parseWslDistroList, uncPathToLinuxPath,
} from "./wslPathParsing.js";

vi.mock("node:net", async (original) => ({
  ...await original<typeof import("node:net")>(),
  createServer: vi.fn(),
}));
vi.mock("node:http", async (original) => ({
  ...await original<typeof import("node:http")>(),
  get: vi.fn(),
}));

const distroTable = "  名称                 状态            版本\r\n" +
  "* Ubuntu 24.04       Running         2\r\n" +
  "  Debian             Not Running     2\r\n" +
  "  Legacy             Stopped         1\r\n" +
  "  Unsupported        Stopped         3\r\n";

describe("WSL paths and output", () => {
  it.each(["utf8", "utf16le"] as const)("decodes %s with or without a BOM", (encoding) => {
    for (const prefix of ["", "\uFEFF"]) {
      expect(decodeWslOutput(Buffer.from(prefix + distroTable, encoding))).toBe(distroTable);
    }
    expect(decodeWslOutput(Buffer.alloc(0))).toBe("");
  });

  it("reads default, spaced names, localized table columns and only known WSL versions", () => {
    expect(parseWslDistroList(distroTable)).toEqual([
      { name: "Ubuntu 24.04", isDefault: true, state: "Running", version: 2 },
      { name: "Debian", isDefault: false, state: "Not Running", version: 2 },
      { name: "Legacy", isDefault: false, state: "Stopped", version: 1 },
    ]);
    expect(parseWslDistroList("* Alpine Stopped 2\n")).toEqual([
      { name: "Alpine", isDefault: true, state: "Stopped", version: 2 },
    ]);
    expect(parseWslDistroList("Windows Subsystem for Linux has no installed distributions.")).toEqual([]);
  });

  it("converts WSL UNC roots and paths without crossing distro boundaries", () => {
    const path = String.raw`\\wsl.localhost\Ubuntu\home\user\竞赛 folder`;
    expect(uncPathToLinuxPath(path, "ubuntu")).toBe("/home/user/竞赛 folder");
    expect(uncPathToLinuxPath(path, "Debian")).toBeNull();
    expect(uncPathToLinuxPath(String.raw`\\wsl$\Ubuntu` + "\\")).toBe("/");
    expect(uncPathToLinuxPath("//WSL$/Ubuntu/home")).toBe("/home");
    expect(uncPathToLinuxPath(String.raw`\\host\Ubuntu\home`)).toBeNull();
    expect(uncPathToLinuxPath(String.raw`\\wsl$\Ubuntu\..\Debian`)).toBeNull();
    expect(linuxPathToUncPath("/home/user/竞赛 folder", "Ubuntu")).toBe(path);
    expect(linuxPathToUncPath("/", "Ubuntu")).toBe(String.raw`\\wsl.localhost\Ubuntu`);
    expect(() => linuxPathToUncPath("home/user", "Ubuntu")).toThrow();
  });

  it("normalizes absolute drive paths without treating drive-relative paths as absolute", () => {
    expect(isWindowsDrivePath(String.raw`d:\My Folder`)).toBe(true);
    expect(isWindowsDrivePath("C:/")).toBe(true);
    expect(isWindowsDrivePath("C:relative")).toBe(false);
    expect(isWindowsDrivePath("/linux")).toBe(false);
    expect(isWindowsDrivePath(String.raw`\\?\D:\My Folder`)).toBe(true);
    expect(normalizeWindowsPathForWslpath(String.raw`\\?\D:\My Folder`)).toBe("D:/My Folder");
  });

  it("maps Linux home paths and Windows paths to safe host paths", () => {
    const hostPath = (path: string, homeDir?: string) => linuxPathToWindowsHostPath(path, "Ubuntu", homeDir);
    expect(hostPath("/home/user/report.md")).toBe("\\\\wsl.localhost\\Ubuntu\\home\\user\\report.md");
    expect(hostPath("/mnt/d/work/a.py")).toBe("\\\\wsl.localhost\\Ubuntu\\mnt\\d\\work\\a.py");
    expect(hostPath("~/report.md", "/home/User Folder")).toBe("\\\\wsl.localhost\\Ubuntu\\home\\User Folder\\report.md");
    expect(hostPath("~", "/home/user")).toBe("\\\\wsl.localhost\\Ubuntu\\home\\user");
    expect(hostPath("C:/Users/user/report.md")).toBe("C:\\Users\\user\\report.md");
    expect(hostPath("\\\\wsl.localhost/Ubuntu/home/user")).toBe("\\\\wsl.localhost\\Ubuntu\\home\\user");
    for (const path of ["/home/user/../other", "/mnt/d/../other", "C:\\Users\\..\\other", "~/../other", "/home/user/\0file"]) {
      expect(() => hostPath(path, "/home/user")).toThrow("Invalid path");
    }
    expect(() => hostPath("~/report.md", "relative/home")).toThrow("Expected an absolute Linux or Windows path");
  });
});

function result(stdout = "", stderr = "", exitCode = 0, encoding: BufferEncoding = "utf8") {
  return { stdout: Buffer.from(stdout, encoding), stderr: Buffer.from(stderr, encoding), exitCode };
}

const runtimeOutput = (nodeVersion = "v24.16.0") => [
  "Shell startup message\n", "hoa-runtime", "x86_64", "/opt/node/bin/node", nodeVersion,
  "/home/user/.local/bin/claude", "", "/var/lib/Data Folder", "/home/User Folder", "/opt/node/bin:/usr/bin", "",
].join("\0");

describe("WSL environment", () => {
  it("checks availability, lists distros, and warms the selected distro", async () => {
    const run = vi.fn<WslExecRunner>().mockResolvedValueOnce(result())
      .mockResolvedValueOnce(result(distroTable, "", 0, "utf16le")).mockResolvedValueOnce(result());
    const environment = new DesktopWslEnvironment(run);
    expect(await environment.checkWslAvailability()).toBe(true);
    expect(await environment.listDistros()).toHaveLength(3);
    await environment.prewarmDistro("Ubuntu 24.04");
    expect(run.mock.calls.map(([args]) => args)).toEqual([
      ["--status"], ["--list", "--verbose"], ["-d", "Ubuntu 24.04", "--cd", "~", "--exec", "true"],
    ]);
  });

  it("distinguishes unavailable WSL, command failures, and cancellation", async () => {
    const run = vi.fn<WslExecRunner>().mockRejectedValueOnce(new Error("ENOENT"))
      .mockResolvedValueOnce(result("", "localized error", 7, "utf16le"))
      .mockRejectedValueOnce(new Error("cancelled"));
    const environment = new DesktopWslEnvironment(run);
    expect(await environment.checkWslAvailability()).toBe(false);
    await expect(environment.listDistros()).rejects.toThrow("code 7: localized error");
    await expect(environment.checkWslAvailability({ signal: AbortSignal.abort() })).rejects.toThrow("cancelled");
  });

  it("delegates drive paths to wslpath and translates same-distro UNC locally", async () => {
    const run = vi.fn<WslExecRunner>().mockResolvedValueOnce(result("/windows/drives/d/My Folder\r\n"))
      .mockResolvedValueOnce(result("unexpected"));
    const environment = new DesktopWslEnvironment(run);
    expect(await environment.translateWindowsPathToLinux(String.raw`D:\My Folder`, "Ubuntu")).toBe("/windows/drives/d/My Folder");
    expect(run).toHaveBeenCalledWith(["-d", "Ubuntu", "--exec", "wslpath", "-u", "D:/My Folder"], undefined);
    expect(await environment.translateWindowsPathToLinux(String.raw`\\wsl$\ubuntu\home`, "Ubuntu")).toBe("/home");
    expect(await environment.translateWindowsPathToLinux(String.raw`\\wsl.localhost\Debian\home`, "Ubuntu")).toBeNull();
    expect(await environment.translateWindowsPathToLinux("relative", "Ubuntu")).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
    expect(await environment.translateWindowsPathToLinux("D:/invalid", "Ubuntu")).toBeNull();
  });

  it("probes Linux arch, Node version, CLI paths, and the distro's home", async () => {
    const run = vi.fn<WslExecRunner>().mockResolvedValueOnce(result(runtimeOutput()))
      .mockResolvedValueOnce(result(runtimeOutput("v22.0.0"))).mockResolvedValueOnce(result("bad output"));
    const environment = new DesktopWslEnvironment(run);
    expect(await environment.probeLinuxRuntime("Ubuntu")).toEqual({
      architecture: "x86_64", node: "/opt/node/bin/node", nodeVersion: "v24.16.0", nodeSupported: true,
      claude: "/home/user/.local/bin/claude", codex: null, hoaHome: "/var/lib/Data Folder",
      homeDir: "/home/User Folder", path: "/opt/node/bin:/usr/bin",
    });
    expect((await environment.probeLinuxRuntime("Ubuntu")).nodeSupported).toBe(false);
    await expect(environment.probeLinuxRuntime("Ubuntu")).rejects.toThrow("incomplete runtime");
    expect(run.mock.calls[0]![0]).toEqual([
      "-d", "Ubuntu", "--cd", "~", "--exec", "env", "-u", "HOA_HOME", "-u", "T3CODE_HOME",
      "/bin/sh", "-lc", expect.stringContaining("node --version"),
    ]);
  });

  it("passes launch arguments literally and strips inherited Windows home variables", () => {
    expect(buildWslServerLaunchArgs({
      distro: "Ubuntu 24.04", node: "/path with space/node", serverEntry: "/path with space/bin.js",
      hoaHome: "/home/user/.hoa", env: { HOA_HOME: "C:/hoa", t3code_home: "C:/T3", PATH: "/usr/bin" },
    })).toEqual([
      "-d", "Ubuntu 24.04", "--cd", "~", "--exec", "env", "-u", "HOA_HOME", "-u", "T3CODE_HOME",
      "PATH=/usr/bin", "HOA_HOME=/home/user/.hoa", "/path with space/node", "/path with space/bin.js", "--bootstrap-fd", "0",
    ]);
    expect(wslHostEnvironment({ hoa_home: "desktop", T3CODE_HOME: "desktop", WSLENV: "PATH/l:HOA_HOME/p:OTHERS/u:T3CODE_HOME", OTHERS: "keep" }))
      .toEqual({ WSLENV: "PATH/l:OTHERS/u", OTHERS: "keep" });
    expect(() => buildWslServerLaunchArgs({
      distro: "Ubuntu", node: "node", serverEntry: "/bin.js", hoaHome: "C:/Windows",
    })).toThrow("Linux HOA_HOME");
  });
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});

async function bundle() {
  const base = await mkdtemp(join(tmpdir(), "hoa-wsl-test-"));
  cleanup.push(() => rm(base, { recursive: true, force: true }));
  const source = join(base, "server");
  const state = join(base, "state");
  await mkdir(join(source, "lib"), { recursive: true });
  await writeFile(join(source, "bin.js"), "entry");
  await writeFile(join(source, "lib", "helper.js"), "helper");
  return { source, state };
}

describe("WSL server tree", () => {
  it("stages concurrent copies, records SHA-256, and resolves the current link", async () => {
    const { source, state } = await bundle();
    const [tree, also] = await Promise.all([
      prepareLocalServerTree(source, state, "v1"), prepareLocalServerTree(source, state, "v1"),
    ]);
    expect(tree).toBe(also);
    expect(tree).toBe(join(state, "wsl-server-tree", "v1"));
    expect(await readFile(join(tree, "bin.js"), "utf8")).toBe("entry");
    const manifest = JSON.parse(await readFile(join(tree, "manifest.sha256.json"), "utf8"));
    expect(manifest.files).toContainEqual({
      path: "bin.js", sha256: "923fe53966c6cd9343e11af776cd4b05be315ea4b200b02e4d5dfb0f929b73bf",
    });
    expect(await readFile(join(tree, ".ready"), "utf8")).toMatch(/^[a-f\d]{64}\n$/);
    const root = join(state, "wsl-server-tree");
    expect(resolve(root, await readlink(join(root, "current")))).toBe(tree);
    expect((await readdir(root)).sort()).toEqual(["current", "v1"]);
  });

  it("rejects altered or extra staged files and publishes a separately verified new version", async () => {
    const { source, state } = await bundle();
    const tree = await prepareLocalServerTree(source, state, "1.0.0");
    await writeFile(join(tree, "bin.js"), "tampered");
    await expect(prepareLocalServerTree(source, state, "1.0.0")).rejects.toThrow("SHA-256 verification");
    await writeFile(join(tree, "bin.js"), "entry");
    await writeFile(join(tree, "unexpected.js"), "tampered");
    await expect(prepareLocalServerTree(source, state, "1.0.0")).rejects.toThrow("SHA-256 verification");
    const next = await prepareLocalServerTree(source, state, "1.0.1");
    const root = join(state, "wsl-server-tree");
    expect(resolve(root, await readlink(join(root, "current")))).toBe(next);
  });

  it("rejects traversal, unsafe bundle entries, and reserved metadata", async () => {
    const { source, state } = await bundle();
    await expect(prepareLocalServerTree(source, state, "../outside")).rejects.toThrow("Invalid server bundle version");
    await writeFile(join(source, ".ready"), "fake");
    await expect(prepareLocalServerTree(source, state, "1")).rejects.toThrow("Reserved server bundle file");
    await rm(join(source, ".ready"));
    await symlink(join(source, "bin.js"), join(source, "symlink.js"), "file");
    await expect(prepareLocalServerTree(source, state, "1")).rejects.toThrow("Unsupported server bundle entry");
  });
});

// Use real subprocess pipes and mock loopback sockets so the suite can also
// run in CI sandboxes that disallow bind/connect.
const testServer = `
  const { readSync, writeSync } = require("node:fs");
  const buffer = Buffer.alloc(4096);
  let line = "";
  while (!line.includes("\\n")) {
    const bytes = readSync(0, buffer);
    if (!bytes) process.exit(10);
    line += buffer.toString("utf8", 0, bytes);
    if (line.length > buffer.length) process.exit(10);
  }
  if (!line.endsWith("\\n") || line.split("\\n").length !== 2) process.exit(10);
  const { host, port, bootstrapToken, readinessSecret } = JSON.parse(line);
  if (host !== "127.0.0.1" || !/^[a-f0-9]{64}$/.test(bootstrapToken) || bootstrapToken === readinessSecret) process.exit(11);
  writeSync(1, JSON.stringify({ port, readinessSecret }) + "\\n");
  setInterval(() => {}, 1000);
`;

function makeBackend(mode = "good", timeout = 2_500) {
  const runner = vi.fn<WslExecRunner>().mockImplementation(async (args) => {
    if (args[0] === "--list") return result(distroTable);
    if (args.includes("-lc")) return result(runtimeOutput());
    if (args.includes("wslpath")) return result("/custom/mount/work\n");
    return result();
  });
  const environment = new DesktopWslEnvironment(runner);
  const guestStops = vi.fn(async () => {});
  let payload: { port: number; readinessSecret: string } | undefined;
  const challenges: string[] = [];
  vi.mocked(get).mockImplementation((input, _options, callback) => {
    const url = input as URL;
    const challenge = url.searchParams.get("challenge");
    if (url.hostname !== "127.0.0.1" || url.pathname !== "/.well-known/hoa/desktop-readiness" ||
        !challenge || !/^[a-f0-9]{64}$/.test(challenge)) throw new Error("Invalid readiness request");
    challenges.push(challenge);
    const request = new EventEmitter() as ReturnType<typeof get>;
    queueMicrotask(() => {
      const response = Object.assign(new EventEmitter(), {
        statusCode: payload?.port === Number(url.port) ? 200 : 503,
        setEncoding() {},
        destroy() {},
      });
      callback!(response as unknown as import("node:http").IncomingMessage);
      if (response.statusCode === 200) {
        const proof = createHmac("sha256", mode === "wrong" ? "wrong" : payload!.readinessSecret)
          .update(challenge).digest("hex");
        response.emit("data", JSON.stringify({ proof }));
        response.emit("end");
      }
    });
    return request;
  });
  const launch = vi.fn(() => {
    payload = undefined;
    const child = spawn(process.execPath, ["-e", testServer], { stdio: "pipe" });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.endsWith("\n")) payload = JSON.parse(output);
    });
    return { child, stopGuest: guestStops };
  });
  const backend = new DesktopWslBackend({
    environment, launch, resolveServerEntry: async () => "/bundle/bin.js",
    findPort: async () => 4177, pollIntervalMs: 25, readinessTimeoutMs: timeout,
  });
  cleanup.push(() => backend.stop());
  return { backend, launch, runner, guestStops, challenges };
}

describe("WSL backend", () => {
  it("authenticates the exact challenge with HMAC-SHA256 and rejects malformed proof", () => {
    const challenge = "what do ya want for nothing?";
    const proof = createReadinessProof("Jefe", challenge);
    expect(proof).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    expect(verifyReadinessProof("Jefe", challenge, proof)).toBe(true);
    for (const invalid of [proof.slice(0, -1), "x".repeat(64), "0".repeat(64)]) {
      expect(verifyReadinessProof("Jefe", challenge, invalid)).toBe(false);
    }
    expect(verifyReadinessProof("Jefe", "changed", proof)).toBe(false);
    expect(verifyReadinessProof("other key", challenge, proof)).toBe(false);
  });

  it("scans 127.0.0.1 and skips a port already bound", async () => {
    const listen = vi.fn();
    vi.mocked(createServer).mockImplementation(() => {
      const listener = Object.assign(new EventEmitter(), {
        listen(options: { port: number; host: string }, callback: () => void) {
          listen(options);
          queueMicrotask(() => {
            if (options.port === 4177) listener.emit("error", Object.assign(new Error("busy"), { code: "EADDRINUSE" }));
            else callback();
          });
        },
        close(callback: () => void) { callback(); },
      });
      return listener as import("node:net").Server;
    });
    await expect(findFreeLoopbackPort(4177, 4177)).rejects.toThrow("No free loopback");
    await expect(findFreeLoopbackPort(4177, 4178)).resolves.toBe(4178);
    expect(listen.mock.calls).toEqual([
      [{ port: 4177, host: "127.0.0.1", exclusive: true }],
      [{ port: 4177, host: "127.0.0.1", exclusive: true }],
      [{ port: 4178, host: "127.0.0.1", exclusive: true }],
    ]);
  });

  it("exposes a token only after a successful HTTP proof, then switches distros and stops", async () => {
    const { backend, launch, guestStops } = makeBackend();
    const start = backend.reconcile();
    expect(backend.getLocalEnvironmentBootstraps()).toEqual([]);
    expect(await start).toMatchObject({ available: true, enabled: true, distro: "Ubuntu 24.04", preflightError: null });
    const [first] = backend.getLocalEnvironmentBootstraps();
    expect(first).toMatchObject({ id: "wsl:ubuntu 24.04", kind: "wsl", runningDistro: "Ubuntu 24.04", ready: true });
    expect(first?.httpBaseUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);
    expect(first?.wsBaseUrl).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    expect(first?.bootstrapToken).toMatch(/^[a-f0-9]{64}$/);
    expect(await backend.toLocalBackendPath("wrong backend", "D:/work")).toBeNull();
    expect(await backend.toLocalBackendPath(first!.id, "D:/work")).toBe("/custom/mount/work");
    expect(await backend.toLocalBackendPath(first!.id, "/home/work")).toBe("/home/work");

    const [switched, reconciled] = await Promise.all([backend.setWslDistro("debian"), backend.setWslOnly(false)]);
    expect(switched.distro).toBe("Debian");
    expect(reconciled.wslOnly).toBe(false);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(guestStops).toHaveBeenCalledTimes(1);
    const [second] = backend.getLocalEnvironmentBootstraps();
    expect(second?.runningDistro).toBe("Debian");
    expect(second?.bootstrapToken).not.toBe(first?.bootstrapToken);
    expect(await backend.toLocalBackendPath(first!.id, "/home/work")).toBeNull();
    await backend.stop();
    expect(guestStops).toHaveBeenCalledTimes(2);
    expect(backend.getLocalEnvironmentBootstraps()).toEqual([]);
    expect(launch.mock.results.every(({ value }) => value.child.exitCode !== null || value.child.signalCode !== null)).toBe(true);
  });

  it("never publishes bootstrap data from an impostor service", async () => {
    const { backend, guestStops, challenges } = makeBackend("wrong", 500);
    expect(await backend.reconcile()).toMatchObject({ preflightError: expect.stringContaining("did not prove readiness") });
    expect(backend.getLocalEnvironmentBootstraps()).toEqual([]);
    expect(guestStops).toHaveBeenCalledTimes(1);
    expect(challenges.length).toBeGreaterThan(1);
    expect(new Set(challenges).size).toBe(challenges.length);
  });

  it("rejects WSL1 and missing Node without launching and allows disabling", async () => {
    const { backend, launch, runner } = makeBackend();
    expect((await backend.setWslDistro("Legacy")).preflightError).toMatch(/WSL2/);
    runner.mockImplementation(async (args) => args[0] === "--list" ? result(distroTable)
      : args.includes("-lc") ? result(runtimeOutput("v23.0.0")) : result());
    expect((await backend.setWslDistro("Debian")).preflightError).toMatch(/Node\.js 24/);
    expect(await backend.setWslBackendEnabled(false)).toMatchObject({ enabled: false, preflightError: null });
    expect(launch).not.toHaveBeenCalled();
  });

  it("aborts an in-flight launch when stopped and rejects a premature process exit", async () => {
    const { backend, launch, guestStops } = makeBackend("wrong", 10_000);
    const startup = backend.reconcile();
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await backend.stop();
    await startup;
    expect(guestStops).toHaveBeenCalledTimes(1);
    expect(backend.getLocalEnvironmentBootstraps()).toEqual([]);

    launch.mockImplementationOnce(() => ({
      child: spawn(process.execPath, ["-e", "process.exit(12)"], { stdio: "pipe" }), stopGuest: guestStops,
    }));
    const state = await backend.reconcile();
    expect(state.preflightError).toMatch(/exited \(12\)|EPIPE/);
    expect(backend.getLocalEnvironmentBootstraps()).toEqual([]);
  });
});
