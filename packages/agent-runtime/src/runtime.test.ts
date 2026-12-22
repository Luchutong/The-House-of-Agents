import {
  mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMcpVerificationReport, buildSafeChildEnv, claudeHistoryEndsOnFailedRequest, claudeMessagesBeforeTrailingAborts,
  claudeResumeSessionAt, detectOverlappingWorkspaces, ensureWorkspaceRuntimeDirs, redactSecrets,
  resolveClaudeResumeOptions, scanProjectAutoDiscovery, SecretStore, syncMountedSkills, TerminalManager,
  testModelConnectionCompatibility,
} from "./index.js";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "hoa-runtime-test-")); });
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("SecretStore", () => {
  it("persists encrypted values and uses private files", () => {
    const store = new SecretStore(root);
    const secret = "private ✨ model credential";
    store.setSecret("model:a", secret);
    store.setSecret("__proto__", "another-value");

    const master = join(root, "secrets", "master.key");
    const data = join(root, "secrets", "secrets.enc.json");
    expect(readFileSync(master)).toHaveLength(32);
    expect(statSync(master).mode & 0o777).toBe(0o600);
    expect(statSync(data).mode & 0o777).toBe(0o600);
    expect(readFileSync(data, "utf8")).not.toContain(secret);

    const reopened = new SecretStore(root);
    expect(reopened.getSecret("model:a")).toBe(secret);
    expect(reopened.getAllKnownSecrets()).toEqual([secret, "another-value"]);
    expect(reopened.deleteSecret("model:a")).toBe(true);
    expect(store.hasSecret("model:a")).toBe(false);
    expect(store.deleteSecret("model:a")).toBe(false);
    expect(store.listRefs()).toEqual(["__proto__"]);
  });

  it("fails authentication if the stored ciphertext changes", () => {
    const store = new SecretStore(root);
    store.setSecret("test", "sensitive");
    const file = join(root, "secrets", "secrets.enc.json");
    const payload = JSON.parse(readFileSync(file, "utf8"));
    const data = Buffer.from(payload.data, "base64");
    data[0] = (data[0] ?? 0) ^ 1;
    payload.data = data.toString("base64");
    writeFileSync(file, JSON.stringify(payload));
    expect(() => store.getSecret("test")).toThrow(/authenticate/);
  });

  it("redacts literal and overlapping secrets, short values, and common token formats", () => {
    const output = redactSecrets("a.b a.b-long XY Bearer unseen sk-fake_example", ["XY", "a.b", "a.b-long", ""]);
    expect(output).toBe(Array(5).fill("[REDACTED]").join(" "));
  });
});

describe("workspace paths", () => {
  it("finds equal and nested roots through symlinks and respects directory boundaries", () => {
    const project = join(root, "project");
    const alias = join(root, "alias");
    mkdirSync(project);
    symlinkSync(project, alias);
    expect(detectOverlappingWorkspaces([
      { id: "project", rootPath: project },
      { id: "alias", rootPath: alias },
      { id: "child", rootPath: join(alias, "not-created") },
      { id: "other", rootPath: join(root, "project-elsewhere") },
    ])).toEqual(new Map([
      ["project", ["alias", "child"]],
      ["alias", ["project", "child"]],
      ["child", ["project", "alias"]],
    ]));
  });

  it("keeps session configs independent and refuses path traversal", () => {
    const directories = ensureWorkspaceRuntimeDirs(root, "workspace");
    expect(directories.forSession("one").codexHome).not.toBe(directories.forSession("two").codexHome);
    expect(directories.forSession("one").claudeConfig).not.toBe(directories.forSession("one").codexHome);
    expect(() => directories.forSession("../escape")).toThrow();
  });
});

describe("MCP verification", () => {
  it("scans the four project files in a plain directory and handles quoted TOML keys", () => {
    mkdirSync(join(root, ".claude"));
    mkdirSync(join(root, ".codex"));
    writeFileSync(join(root, ".mcp.json"), '{"mcpServers":{"allowed":{"command":"true"}}}');
    writeFileSync(join(root, ".claude/settings.json"), '{"mcpServers":{"settings":{"command":"true"}}}');
    writeFileSync(join(root, ".claude/settings.local.json"), '{"mcpServers":{"local":{"command":"true"}}}');
    writeFileSync(join(root, ".codex/config.toml"), [
      'prompt = """',
      '[mcp_servers.fake]',
      '"""',
      'mcp_servers.single.command = "true"',
      '# [mcp_servers.commented]',
      '[mcp_servers.bare]',
      'command = "true"',
      '[mcp_servers."with.dot"] # trailing comment',
      'command = "true"',
      "[ 'mcp_servers' . 'literal' ]",
      'command = "true"',
      '[mcp_servers.bare.env]',
      'FOO = "bar"',
    ].join("\n"));

    const findings = scanProjectAutoDiscovery(root, new Set(["allowed", "bare"]));
    expect(findings.map(({ serverName, authorized }) => [serverName, authorized])).toEqual([
      ["allowed", true], ["settings", false], ["local", false], ["single", false],
      ["bare", true], ["with.dot", false], ["literal", false],
    ]);
    expect(findings[1]?.sourceFile).toBe(join(root, ".claude/settings.json"));
  });

  it("prioritizes unauthorized findings, rejects active project layers and distinguishes an unavailable query", () => {
    const base = { workspaceId: "workspace", sessionId: "session", configuredServerNames: ["allowed"] };
    const connected = { name: "allowed", status: "connected", source: "workbench", tools: ["check"] } as const;
    const discovered = { ...connected, tools: [...connected.tools] };
    const projectFindings = [{
      sourceFile: join(root, ".mcp.json"), kind: "claude-mcp-json" as const, serverName: "unexpected", authorized: false,
    }];

    expect(buildMcpVerificationReport({ ...base, discoveredServers: [discovered] }))
      .toMatchObject({ verified: true, verificationStatus: "verified", connectedServerNames: ["allowed"] });
    expect(buildMcpVerificationReport(base)).toMatchObject({ verified: false, verificationStatus: "unverifiable" });
    expect(buildMcpVerificationReport({ ...base, projectFindings }).verificationStatus).toBe("unauthorized_detected");
    expect(buildMcpVerificationReport({ ...base, discoveredServers: [discovered], activeProjectLayers: true }).verificationStatus)
      .toBe("unauthorized_detected");
    expect(buildMcpVerificationReport({ ...base, discoveredServers: [{ ...discovered, name: "other" }] }).verificationStatus)
      .toBe("unauthorized_detected");
    expect(buildMcpVerificationReport({ ...base, discoveredServers: [{ ...discovered, source: "project_config" }] }).verificationStatus)
      .toBe("unauthorized_detected");
  });
});

describe("child processes", () => {
  it("only passes system defaults and non-secret workspace env", () => {
    for (const key of [
      "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "OPENAI_API_KEY", "OPENAI_BASE_URL",
      "CODEX_HOME", "CLAUDE_CONFIG_DIR", "T3CODE_HOME", "HOA_MODEL_API_KEY",
    ]) vi.stubEnv(key, "inherited-credential");
    const environment = buildSafeChildEnv({
      PROJECT: "one", OPENAI_API_KEY: "workspace-credential", CUSTOM_API_TOKEN: "custom", KEY_ALIAS: "known-value",
    }, ["known-value"]);
    expect(Object.keys(environment).sort()).toEqual(["HOME", "LANG", "PATH", "PROJECT", "TERM", "USER"]);
    expect(environment.PATH).toContain("/.local/bin:/usr/local/bin:/usr/bin:/bin");
    expect(environment.PROJECT).toBe("one");
  });

  it("rejects incompatible model protocols before trying to launch a CLI", async () => {
    const result = await testModelConnectionCompatibility({
      agentType: "codex",
      modelConnection: {
        modelId: "mock", name: "mock", baseUrl: "http://127.0.0.1:1",
        authScheme: "api-key", protocol: "openai-chat-completions",
      },
      apiKey: "mock-credential", binaryPath: "/nonexistent/agent",
    });
    expect(result).toMatchObject({ ok: false, streamingOk: false, toolCallOk: false, toolResultOk: false });
    expect(result.error).toMatch(/Chat Completions/);
  });
});

describe("TerminalManager", () => {
  it.each(["default PTY", "Python PTY fallback"])("isolates cwd, input and env and reclaims PIDs with the %s", async backend => {
    if (backend === "Python PTY fallback") {
      const pty = createRequire(import.meta.url)("node-pty") as typeof import("node-pty");
      vi.spyOn(pty, "spawn").mockImplementation(() => { throw new Error("native PTY unavailable"); });
    }

    vi.stubEnv("ANTHROPIC_API_KEY", "ambient-anthropic-secret");
    vi.stubEnv("OPENAI_API_KEY", "ambient-openai-secret");
    const aPath = realpathSync(mkdirSync(join(root, "a"), { recursive: true })!);
    const bPath = realpathSync(mkdirSync(join(root, "b"), { recursive: true })!);
    const terminals = new TerminalManager();
    const output = new Map<string, string>();
    terminals.onEvent(event => {
      if (event.type === "terminal.output") {
        output.set(event.terminalId, (output.get(event.terminalId) ?? "") + event.data);
      }
    });
    try {
      const a = terminals.createTerminal({ id: "a", rootPath: aPath, envVars: { IDENTIFIER: "only-a", MODEL_API_KEY: "model-secret" } });
      const b = terminals.createTerminal({ id: "b", rootPath: bPath, envVars: { IDENTIFIER: "only-b" } });
      terminals.write(a.id, "printf 'WORKDIR:%s ENV:%s SECRETS:%s:%s:%s\\n' \"$PWD\" \"$IDENTIFIER\" \"$OPENAI_API_KEY\" \"$ANTHROPIC_API_KEY\" \"$MODEL_API_KEY\"\r");
      terminals.write(b.id, "printf 'WORKDIR:%s ENV:%s\\n' \"$PWD\" \"$IDENTIFIER\"\r");
      await vi.waitFor(() => {
        expect(output.get(a.id)).toContain(`WORKDIR:${aPath} ENV:only-a SECRETS:::`);
        expect(output.get(b.id)).toContain(`WORKDIR:${bPath} ENV:only-b`);
      });
      expect(output.get(a.id)).not.toContain("only-b");
      expect(output.get(b.id)).not.toContain("only-a");
      terminals.resize(b.id, 91, 37);
      terminals.write(b.id, "stty size\r");
      await vi.waitFor(() => expect(output.get(b.id)).toContain("37 91"));
      expect(await terminals.closeWorkspaceTerminals("a")).toEqual([a.pid]);
      expect(() => process.kill(a.pid!, 0)).toThrow(/ESRCH/);
      expect(terminals.listTerminals().map(terminal => terminal.id)).toEqual([b.id]);
      expect(() => process.kill(b.pid!, 0)).not.toThrow();
      expect(await terminals.disposeAll()).toEqual([b.pid]);
      expect(() => process.kill(b.pid!, 0)).toThrow(/ESRCH/);
    } finally {
      await terminals.disposeAll();
    }
  });
});

describe("Claude transcript resume helpers (ported from T3 Code)", () => {
  it("strips trailing interrupt markers and rejected tool results to compute resumeSessionAt", () => {
    const messages = [
      { type: "user", uuid: "u1", message: { content: "clone repo" } },
      { type: "assistant", uuid: "a1", message: { content: [{ type: "tool_use", id: "t1", name: "Bash" }] } },
      {
        type: "user",
        uuid: "u2",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              is_error: true,
              content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
            },
          ],
        },
      },
      {
        type: "user",
        uuid: "u3",
        message: { content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] },
      },
    ];
    expect(claudeMessagesBeforeTrailingAborts(messages)).toBe(2);
    expect(claudeResumeSessionAt(messages)).toBe("a1");
    expect(claudeHistoryEndsOnFailedRequest(messages)).toBe(false);
  });

  it("reads transcripts from isolated CLAUDE_CONFIG_DIR and detects synthetic failed requests", () => {
    const projectDir = join(root, "projects", "-tmp-demo");
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      join(projectDir, "sess-1.jsonl"),
      [
        JSON.stringify({ type: "user", uuid: "u1", message: { content: "hi" } }),
        JSON.stringify({ type: "assistant", uuid: "a1", message: { content: [{ type: "text", text: "ok" }] } }),
        JSON.stringify({ type: "user", uuid: "u2", message: { content: "[Request interrupted by user]" } }),
      ].join("\n"),
    );
    expect(resolveClaudeResumeOptions(root, "sess-1")).toEqual({
      resumeSessionAt: "a1",
      endsOnFailedRequest: false,
    });

    writeFileSync(
      join(projectDir, "sess-failed.jsonl"),
      [
        JSON.stringify({ type: "user", uuid: "u1", message: { content: "hi" } }),
        JSON.stringify({
          type: "assistant",
          uuid: "a-err",
          message: { model: "<synthetic>", content: [{ type: "text", text: "API Error" }] },
        }),
      ].join("\n"),
    );
    expect(resolveClaudeResumeOptions(root, "sess-failed")).toEqual({
      endsOnFailedRequest: true,
    });
  });

  it("projects and cleans up mounted skill symlinks inside isolated config directories", () => {
    const isolated = join(root, "isolated");
    const skillA = join(root, "src-skills", "alpha");
    const skillB = join(root, "src-skills", "beta");
    mkdirSync(skillA, { recursive: true });
    mkdirSync(skillB, { recursive: true });
    writeFileSync(join(skillA, "SKILL.md"), "# alpha");
    writeFileSync(join(skillB, "SKILL.md"), "# beta");

    const skillsDir = syncMountedSkills(isolated, [
      { slashName: "alpha", skillDir: skillA },
      { slashName: "../escape", skillDir: skillB },
    ]);
    expect(realpathSync(join(skillsDir, "alpha"))).toBe(realpathSync(skillA));
    expect(() => statSync(join(skillsDir, "..", "escape"))).toThrow();

    syncMountedSkills(isolated, [{ slashName: "beta", skillDir: skillB }]);
    expect(() => statSync(join(skillsDir, "alpha"))).toThrow();
    expect(realpathSync(join(skillsDir, "beta"))).toBe(realpathSync(skillB));
  });
});
