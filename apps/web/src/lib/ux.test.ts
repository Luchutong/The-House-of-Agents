import { describe, expect, it } from "vitest";
import type { SessionMessage } from "@hoa/contracts";
import {
  classifyMarkdownHref,
  inlineCodeFilePathCandidate,
  resolveFileLinkTarget,
} from "./fileLinks";
import { deriveAssistantTurnStages } from "./turnTimeline";

describe("fileLinks (T3 Code inline-code & markdown file link rules)", () => {
  it("recognizes artifact paths from the screenshot while rejecting API routes and code identifiers", () => {
    // True artifact paths from the screenshot -> MUST link
    expect(inlineCodeFilePathCandidate("/home/luchitong/CCB/CCB_API.md")).toBe("/home/luchitong/CCB/CCB_API.md");
    expect(inlineCodeFilePathCandidate("/home/luchitong/CCB/ccb.py")).toBe("/home/luchitong/CCB/ccb.py");
    expect(inlineCodeFilePathCandidate("~/.config/ccb/credentials.json")).toBe("~/.config/ccb/credentials.json");
    expect(inlineCodeFilePathCandidate("~/.config/ccb/token")).toBe("~/.config/ccb/token");
    expect(inlineCodeFilePathCandidate("src/server.ts:42")).toBe("src/server.ts:42");
    expect(inlineCodeFilePathCandidate("./exp.py:12-20")).toBe("./exp.py:12-20");

    // Non-file API routes, globs, templates, and JS identifiers from the screenshot -> MUST NOT link
    expect(inlineCodeFilePathCandidate("/api/ct/...")).toBeNull();
    expect(inlineCodeFilePathCandidate("/ct/")).toBeNull();
    expect(inlineCodeFilePathCandidate("/arena/")).toBeNull();
    expect(inlineCodeFilePathCandidate("/config.json")).toBeNull();
    expect(inlineCodeFilePathCandidate("/race/{id}/rank/")).toBeNull();
    expect(inlineCodeFilePathCandidate("/saas/contest/web/public/ctf-situation")).toBeNull();
    expect(inlineCodeFilePathCandidate("api-*.js")).toBeNull();
    expect(inlineCodeFilePathCandidate("/${...}")).toBeNull();
    expect(inlineCodeFilePathCandidate("window.open(race_url)")).toBeNull();
    expect(inlineCodeFilePathCandidate("request.delete")).toBeNull();
    expect(inlineCodeFilePathCandidate("jeopardy_race")).toBeNull();
    expect(inlineCodeFilePathCandidate("api-xH4gLcl1.js")).toBeNull();
    expect(inlineCodeFilePathCandidate("127.0.0.1:8080")).toBeNull();
    expect(inlineCodeFilePathCandidate("$HOME/.zshrc")).toBeNull();
  });

  it("expands ~/ paths and computes workspaceRelativePath and line ranges", () => {
    const resolvedHome = resolveFileLinkTarget("~/.config/ccb/credentials.json", {
      workspaceRoot: "/home/luchitong/CCB",
      homeDir: "/home/luchitong",
    });
    expect(resolvedHome).toMatchObject({
      resolvedPath: "/home/luchitong/.config/ccb/credentials.json",
      workspaceRelativePath: null,
    });

    const resolvedInWs = resolveFileLinkTarget("/home/luchitong/CCB/ccb.py:42-55", {
      workspaceRoot: "/home/luchitong/CCB",
      homeDir: "/home/luchitong",
    });
    expect(resolvedInWs).toMatchObject({
      resolvedPath: "/home/luchitong/CCB/ccb.py",
      workspaceRelativePath: "ccb.py",
      line: 42,
      endLine: 55,
    });
  });

  it("classifies explicit markdown file://, local, and external https links", () => {
    const fileUrl = classifyMarkdownHref("file:///home/luchitong/CCB/CCB_API.md#L15", {
      workspaceRoot: "/home/luchitong/CCB",
      homeDir: "/home/luchitong",
    });
    expect(fileUrl).toMatchObject({
      kind: "file",
      link: {
        resolvedPath: "/home/luchitong/CCB/CCB_API.md",
        workspaceRelativePath: "CCB_API.md",
        line: 15,
      },
    });

    const bareWithLine = classifyMarkdownHref("README.md:42", {
      workspaceRoot: "/home/luchitong/CCB",
    });
    expect(bareWithLine).toMatchObject({
      kind: "file",
      link: {
        resolvedPath: "/home/luchitong/CCB/README.md",
        workspaceRelativePath: "README.md",
        line: 42,
      },
    });

    const ext = classifyMarkdownHref("https://example.com/docs", {
      workspaceRoot: "/home/luchitong/CCB",
    });
    expect(ext).toEqual({ kind: "external", url: "https://example.com/docs" });

    expect(classifyMarkdownHref("javascript:alert(1)", {})).toBeNull();
  });
});

describe("turnTimeline (T3 Code staged timeline & TurnFold)", () => {
  const baseMessage = (overrides: Partial<SessionMessage>): SessionMessage => ({
    id: "m1",
    sessionId: "s1",
    role: "assistant",
    content: "阶段1\n\n阶段2\n\n最终结论",
    toolCalls: [
      { id: "t1", name: "Bash", input: { command: "curl ..." }, status: "completed", startedAt: "2026-01-01T00:00:01Z", completedAt: "2026-01-01T00:00:02Z" },
      { id: "t2", name: "Bash", input: { command: "curl -H ..." }, status: "completed", startedAt: "2026-01-01T00:00:04Z", completedAt: "2026-01-01T00:00:05Z" },
    ],
    segments: [
      { id: "seg1", kind: "text", text: "我先查看工作目录。", itemId: "msg1:0", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:01Z" },
      { id: "tool:t1", kind: "tool", toolCallId: "t1", createdAt: "2026-01-01T00:00:01Z" },
      { id: "seg2", kind: "text", text: "WAF 拦截了默认 UA，我换浏览器头再试。", itemId: "msg2:0", createdAt: "2026-01-01T00:00:03Z", updatedAt: "2026-01-01T00:00:04Z" },
      { id: "tool:t2", kind: "tool", toolCallId: "t2", createdAt: "2026-01-01T00:00:04Z" },
      { id: "seg3", kind: "text", text: "## 成果\n- `/home/luchitong/CCB/CCB_API.md`\n- `/home/luchitong/CCB/ccb.py`", itemId: "msg3:0", createdAt: "2026-01-01T00:00:06Z", updatedAt: "2026-01-01T00:00:07Z" },
    ],
    modelConnectionId: null,
    modelId: "deepseek-flash",
    status: "completed",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:07Z",
    ...overrides,
  });

  it("folds intermediate narration stages and tool calls behind TurnFold on settled turns, keeping only final reply visible", () => {
    const derived = deriveAssistantTurnStages(baseMessage({ status: "completed" }));
    expect(derived.canFold).toBe(true);
    expect(derived.foldedStages.map(s => s.kind)).toEqual(["text", "work-group", "text", "work-group"]);
    expect(derived.foldedToolCount).toBe(2);
    expect(derived.foldedTextStageCount).toBe(2);
    expect(derived.visibleStages).toHaveLength(1);
    expect(derived.visibleStages[0]?.kind).toBe("text");
    expect(derived.copyText).toContain("/home/luchitong/CCB/CCB_API.md");
    expect(derived.copyText).not.toContain("WAF 拦截");
  });

  it("keeps all stages interleaved and unfolded while streaming", () => {
    const derived = deriveAssistantTurnStages(baseMessage({ status: "streaming" }));
    expect(derived.canFold).toBe(false);
    expect(derived.foldedStages).toHaveLength(0);
    expect(derived.visibleStages.map(s => s.kind)).toEqual(["text", "work-group", "text", "work-group", "text"]);
  });

  it("retains preceding substantive answer when terminal reply is a thin sign-off", () => {
    const longAnswer = "这是一份完整的调研报告，详细记录了全部接口路径、认证流程、租户头逻辑以及后续脚本调用方法。".repeat(6);
    const derived = deriveAssistantTurnStages(
      baseMessage({
        segments: [
          { id: "seg1", kind: "text", text: "先查一下目录。", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:01Z" },
          { id: "tool:t1", kind: "tool", toolCallId: "t1", createdAt: "2026-01-01T00:00:01Z" },
          { id: "seg2", kind: "text", text: longAnswer, createdAt: "2026-01-01T00:00:03Z", updatedAt: "2026-01-01T00:00:04Z" },
          { id: "tool:t2", kind: "tool", toolCallId: "t2", createdAt: "2026-01-01T00:00:04Z" },
          { id: "seg3", kind: "text", text: "已保存到本地。", createdAt: "2026-01-01T00:00:06Z", updatedAt: "2026-01-01T00:00:07Z" },
        ],
      }),
    );
    expect(derived.canFold).toBe(true);
    expect(derived.visibleStages.filter(s => s.kind === "text")).toHaveLength(2);
  });
});
