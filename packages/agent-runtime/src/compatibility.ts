import {
  checkAgentProtocolCompatibility,
  type AgentType, type ReasoningEffort, type TestModelConnectionResult,
} from "@hoa/contracts";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeTransport } from "./claudeTransport.js";
import { CodexTransport } from "./codexTransport.js";
import { redactSecrets, writePrivateFile } from "./secrets.js";
import type { AgentLaunchConfig, AgentTransport, NormalizedAgentEvent } from "./types.js";

export interface TestModelConnectionOptions {
  agentType: AgentType;
  modelConnection: AgentLaunchConfig["modelConnection"];
  apiKey: string;
  knownSecrets?: Iterable<string>;
  binaryPath?: string;
  reasoningEffort?: ReasoningEffort | null;
  timeoutMs?: number;
}

const probeName = "hoa_probe";
const qualifiedProbeName = `mcp__${probeName}__${probeName}`;

function probeScript(marker: string): string {
  return `
const readline = require("node:readline");
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  let result;
  switch (request.method) {
    case "initialize":
      result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "${probeName}", version: "1.0.0" } };
      break;
    case "tools/list":
      result = { tools: [{ name: "${probeName}", description: "Return a short compatibility code.",
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] };
      break;
    case "tools/call":
      if (request.params.name === "${probeName}") {
        result = { content: [{ type: "text", text: ${JSON.stringify(marker)} }] };
      }
      break;
    case "ping":
      result = {};
      break;
  }
  const response = result
    ? { result }
    : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...response }) + "\\n");
});
`;
}

export async function testModelConnectionCompatibility(options: TestModelConnectionOptions): Promise<TestModelConnectionResult> {
  const started = Date.now();
  const { agentType, modelConnection, apiKey } = options;
  const protocol = modelConnection.protocol;
  const result: TestModelConnectionResult = {
    ok: false, agentType, protocol, streamingOk: false, toolCallOk: false, toolResultOk: false,
    latencyMs: 0, warnings: [],
  };
  const compatibility = checkAgentProtocolCompatibility(agentType, protocol);
  if (!compatibility.compatible) return { ...result, error: compatibility.reason, latencyMs: Date.now() - started };

  const secrets = [apiKey, ...(options.knownSecrets ?? [])];
  const marker = `hoa-compat-${randomUUID()}`;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const transport: AgentTransport = agentType === "codex" ? new CodexTransport() : new ClaudeTransport();
  let root: string | undefined;
  let unsubscribe: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let assistantText = "";
  let probeReturned = false;
  let lastError: string | undefined;

  try {
    root = mkdtempSync(join(tmpdir(), "hoa-model-probe-"));
    const workspaceRoot = join(root, "workspace");
    const serverPath = join(root, "probe.cjs");
    mkdirSync(workspaceRoot, { mode: 0o700 });
    writePrivateFile(serverPath, probeScript(marker));
    const finished = new Promise<void>((resolve, reject) => {
      function handleEvent(event: NormalizedAgentEvent) {
        switch (event.type) {
          case "text_delta":
            if (event.streamed && event.delta) result.streamingOk = true;
            assistantText += event.delta;
            break;
          case "tool_call":
            if (event.toolCall.name !== qualifiedProbeName) break;
            result.toolCallOk = true;
            if (event.toolCall.status === "completed" && !event.toolCall.isError) {
              probeReturned ||= event.toolCall.output?.includes(marker) === true;
            }
            break;
          case "approval_request":
            void transport.resolveApproval(
              event.nativeRequestId, event.kind === "tool" && event.toolName === qualifiedProbeName ? "allow" : "deny",
            ).catch(reject);
            break;
          case "error":
            if (!event.willRetry) lastError = event.message;
            break;
          case "turn_completed":
            if (event.status === "completed") resolve();
            else reject(new Error(event.error ?? lastError ?? `Compatibility turn ${event.status}`));
            break;
          case "exit":
            reject(new Error(lastError ?? `Agent exited during compatibility test (code ${event.exitCode ?? "unknown"})`));
            break;
        }
      }
      unsubscribe = transport.onEvent(handleEvent);
    });

    const run = (async () => {
      const probeEffort = options.reasoningEffort === undefined ? "low" : options.reasoningEffort ?? undefined;
      await transport.start({
        hoaHome: join(root!, "runtime"), workspaceId: "probe", workspaceRoot, sessionId: "probe",
        modelConnection, apiKey, approvalMode: "manual",
        ...(probeEffort ? { reasoningEffort: probeEffort } : {}),
        binaryPath: options.binaryPath,
        requestTimeoutMs: Math.min(timeoutMs, 30_000), knownSecrets: secrets,
        mcpServers: [{ name: probeName, transport: "stdio", command: process.execPath, args: [serverPath] }],
      });
      await transport.sendTurn("Call the hoa_probe MCP tool with no arguments. Reply with the exact code it returns.");
    })();

    await Promise.race([
      Promise.all([run, finished]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Model compatibility test timed out")), timeoutMs);
      }),
    ]);
    result.toolResultOk = probeReturned && assistantText.includes(marker);
    result.ok = result.streamingOk && result.toolCallOk && result.toolResultOk;
    if (!result.ok) {
      const missing = [
        !result.streamingOk && "streamed text",
        !result.toolCallOk && "the MCP probe call",
        !result.toolResultOk && "the MCP result in the model's reply",
      ].filter(Boolean);
      result.error = `Compatibility test did not observe ${missing.join(", ")}`;
    }
  } catch (error) {
    result.error = redactSecrets(error instanceof Error ? error.message : String(error), secrets);
  } finally {
    if (timer) clearTimeout(timer);
    unsubscribe?.();
    try {
      await transport.stop();
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
    }
  }
  return { ...result, latencyMs: Date.now() - started };
}
