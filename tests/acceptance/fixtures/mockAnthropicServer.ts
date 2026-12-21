import { type ServerResponse } from "node:http";
import {
  array, matchingTool, object, sendJson, startEvents, startMockHttp, string,
  type CapturedModelRequest, type JsonObject, type MockModelReply, type MockModelServer,
} from "./mockHttp.js";

export interface CapturedAnthropicRequest extends CapturedModelRequest {
  apiKeyHeader: string | undefined;
  messages: unknown[];
}

export interface MockAnthropicServerOptions {
  serverTag?: string;
  expectedApiKey?: string;
  expectedAuthToken?: string;
  /** Return undefined to use the built-in prompt scripts. */
  handler?: (request: CapturedAnthropicRequest) => MockModelReply | undefined | Promise<MockModelReply | undefined>;
}

export type MockAnthropicServer = MockModelServer<CapturedAnthropicRequest>;

function script(request: CapturedAnthropicRequest, serverTag: string): MockModelReply {
  let prompt = "";
  let results: JsonObject[] = [];
  for (const entry of request.messages) {
    const message = object(entry);
    if (message.role !== "user") continue;
    const blocks = array(message.content).map(object);
    const text = string(message.content) ?? blocks
      .filter(block => block.type === "text")
      .map(block => string(block.text) ?? "")
      .join("\n");
    const userText = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
    if (userText) {
      prompt = userText;
      results = [];
    }
    results.push(...blocks.filter(block => block.type === "tool_result"));
  }

  const mcp = /USE_MCP_TOOL:[ \t]*([^\s]+)/.exec(prompt)?.[1]
    ?? (/\bhoa_probe\b/.test(prompt) ? "hoa_probe" : undefined);
  const filePath = /REQUIRE_APPROVAL_WRITE:[ \t]*([^\r\n]+)/.exec(prompt)?.[1]?.trim();
  if (results.length) {
    const text = results.map(result => {
      const output = result.content;
      const parts = array(output).flatMap(part => {
        const block = object(part);
        return block.type === "text" && typeof block.text === "string" ? [block.text] : [];
      });
      return string(output) ?? (parts.length ? parts.join("\n") : JSON.stringify(output ?? null));
    }).join("\n");
    let label = "Tool result";
    if (filePath) label = results.some(result => result.is_error === true) ? "Write denied or failed" : "Write succeeded";
    return { type: "text", text: `${label}: ${text}` };
  }

  if (mcp) {
    const name = matchingTool(request.tools, mcp);
    if (name) return { type: "tool", name, arguments: {} };
  }
  if (filePath) {
    return { type: "tool", name: "Write", arguments: { file_path: filePath, content: "Acceptance fixture write\n" } };
  }

  return { type: "text", text: `[${serverTag}] model=${request.model ?? "unknown"}` };
}

function respond(response: ServerResponse, request: CapturedAnthropicRequest, reply: MockModelReply, index: number): void {
  const block = reply.type === "text"
    ? { type: "text", text: reply.text }
    : { type: "tool_use", id: `toolu_mock_${index}`, name: reply.name, input: reply.arguments };
  const stopReason = reply.type === "text" ? "end_turn" : "tool_use";
  const usage = { input_tokens: 32, output_tokens: 12, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const message = {
    id: `msg_mock_${index}`,
    type: "message",
    role: "assistant",
    model: request.model ?? "unknown",
    stop_sequence: null,
  };

  if (request.body.stream !== true) {
    sendJson(response, 200, { ...message, content: [block], stop_reason: stopReason, usage });
    return;
  }

  const event = startEvents(response);
  event("message_start", {
    type: "message_start",
    message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } },
  });
  const startBlock = block.type === "tool_use" ? { ...block, input: {} } : { type: "text", text: "" };
  event("content_block_start", { type: "content_block_start", index: 0, content_block: startBlock });
  const delta = reply.type === "tool"
    ? { type: "input_json_delta", partial_json: JSON.stringify(reply.arguments) }
    : { type: "text_delta", text: reply.text };
  event("content_block_delta", { type: "content_block_delta", index: 0, delta });
  event("content_block_stop", { type: "content_block_stop", index: 0 });
  event("message_delta", {
    type: "message_delta",
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: usage.output_tokens },
  });
  event("message_stop", { type: "message_stop" });
  response.end();
}

export function startMockAnthropicServer(options: MockAnthropicServerOptions = {}): Promise<MockAnthropicServer> {
  return startMockHttp<CapturedAnthropicRequest>(
    "/v1/messages",
    request => ({
      ...request,
      apiKeyHeader: string(request.headers["x-api-key"]),
      messages: array(request.body.messages),
    }),
    async (request, response, index) => {
      if (
        (options.expectedApiKey !== undefined && request.apiKeyHeader !== options.expectedApiKey) ||
        (options.expectedAuthToken !== undefined && request.authHeader !== `Bearer ${options.expectedAuthToken}`)
      ) {
        sendJson(response, 401, {
          type: "error",
          error: { type: "authentication_error", message: "Invalid credentials" },
        });
        return;
      }
      const reply = await options.handler?.(request) ?? script(request, options.serverTag ?? "anthropic");
      respond(response, request, reply, index);
    },
    (response, status, message) => sendJson(response, status, {
      type: "error",
      error: { type: status === 500 ? "api_error" : status === 404 ? "not_found_error" : "invalid_request_error", message },
    }),
  );
}
