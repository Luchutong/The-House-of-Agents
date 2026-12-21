import { type ServerResponse } from "node:http";
import {
  array, matchingTool, object, sendJson, startEvents, startMockHttp, string,
  type CapturedModelRequest, type JsonObject, type MockModelReply, type MockModelServer,
} from "./mockHttp.js";

export interface CapturedOpenAiRequest extends CapturedModelRequest {
  input: string | unknown[] | undefined;
}

export interface MockOpenAiServerOptions {
  serverTag?: string;
  expectedApiKey?: string;
  /** Return undefined to use the built-in prompt scripts. */
  handler?: (request: CapturedOpenAiRequest) => MockModelReply | undefined | Promise<MockModelReply | undefined>;
}

export type MockOpenAiServer = MockModelServer<CapturedOpenAiRequest>;

function inputText(content: unknown): string {
  return string(content) ?? contentText(content).join("\n");
}

function contentText(content: unknown): string[] {
  return array(content).flatMap(entry => {
    const part = object(entry);
    return (part.type === "input_text" || part.type === "text") && typeof part.text === "string" ? [part.text] : [];
  });
}

function script(request: CapturedOpenAiRequest, serverTag: string): MockModelReply {
  let prompt = string(request.input) ?? "";
  let outputs: string[] = [];
  for (const entry of array(request.input)) {
    const item = object(entry);
    if (item.role === "user") {
      const text = inputText(item.content).trim();
      if (text.startsWith("<environment_context>") || !text) continue;
      prompt = text;
      outputs = [];
    } else if (item.type === "function_call_output") {
      const parts = contentText(item.output);
      outputs.push(string(item.output) ?? (parts.length ? parts.join("\n") : JSON.stringify(item.output ?? null)));
    }
  }

  if (outputs.length) return { type: "text", text: `Tool result: ${outputs.join("\n")}` };

  const mcp = /USE_MCP_TOOL:[ \t]*([^\s]+)/.exec(prompt)?.[1]
    ?? (/\bhoa_probe\b/.test(prompt) ? "hoa_probe" : undefined);
  if (mcp) {
    for (const rawTool of array(request.body.tools)) {
      const obj = object(rawTool);
      const ns = string(obj.name);
      if (obj.type === "namespace" && ns) {
        for (const child of array(obj.tools)) {
          const childName = string(object(child).name);
          if (childName && (childName === mcp || `${ns}__${childName}`.includes(mcp))) {
            return { type: "tool", namespace: ns, name: childName, arguments: {} };
          }
        }
      }
    }
    const name = matchingTool(request.tools, mcp);
    if (name) return { type: "tool", name, arguments: {} };
  }

  const command = /REQUIRE_APPROVAL_CMD:[ \t]*([^\r\n]+)/.exec(prompt)?.[1]?.trim();
  if (command) {
    const name = ["shell_command", "exec_command"].find(candidate => request.tools.includes(candidate));
    if (name) {
      const tool = array(request.body.tools).map(object).find(definition => definition.name === name);
      const properties = object(object(tool?.parameters).properties);
      const args: JsonObject = { command };
      if (Object.hasOwn(properties, "sandbox_permissions")) args.sandbox_permissions = "require_escalated";
      if (Object.hasOwn(properties, "justification")) args.justification = "Request approval for the acceptance test command.";
      return { type: "tool", name, arguments: args };
    }
  }

  return { type: "text", text: `[${serverTag}] model=${request.model ?? "unknown"}` };
}

function respond(response: ServerResponse, request: CapturedOpenAiRequest, reply: MockModelReply, index: number): void {
  const writeEvent = startEvents(response);
  let sequence = 0;
  const event = (type: string, data: JsonObject) => writeEvent(type, { type, sequence_number: sequence++, ...data });
  const envelope = {
    id: `resp_mock_${index}`,
    object: "response",
    created_at: Math.floor(request.timestamp / 1000),
    model: request.model ?? "unknown",
    error: null,
    incomplete_details: null,
    parallel_tool_calls: false,
  };
  event("response.created", { response: { ...envelope, status: "in_progress", output: [], usage: null } });

  const position = { output_index: 0 };
  let item: JsonObject;
  if (reply.type === "tool") {
    const call: JsonObject = {
      id: `fc_mock_${index}`,
      type: "function_call",
      call_id: `call_mock_${index}`,
      name: reply.name,
      ...(reply.namespace ? { namespace: reply.namespace } : {}),
    };
    const argumentsJson = JSON.stringify(reply.arguments);
    event("response.output_item.added", { ...position, item: { ...call, status: "in_progress", arguments: "" } });
    const callPosition = { ...position, item_id: call.id };
    event("response.function_call_arguments.delta", { ...callPosition, delta: argumentsJson });
    event("response.function_call_arguments.done", { ...callPosition, arguments: argumentsJson, name: reply.name });
    item = { ...call, status: "completed", arguments: argumentsJson };
  } else {
    const message = { id: `msg_mock_${index}`, type: "message", role: "assistant" };
    const textPosition = { ...position, item_id: message.id, content_index: 0 };
    const part = { type: "output_text", text: reply.text, annotations: [], logprobs: [] };
    event("response.output_item.added", { ...position, item: { ...message, status: "in_progress", content: [] } });
    event("response.content_part.added", { ...textPosition, part: { ...part, text: "" } });
    event("response.output_text.delta", { ...textPosition, delta: reply.text, logprobs: [] });
    event("response.output_text.done", { ...textPosition, text: reply.text, logprobs: [] });
    event("response.content_part.done", { ...textPosition, part });
    item = { ...message, status: "completed", content: [part] };
  }
  event("response.output_item.done", { ...position, item });
  event("response.completed", {
    response: {
      ...envelope,
      status: "completed",
      output: [item],
      usage: {
        input_tokens: 32,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens: 12,
        output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: 44,
      },
    },
  });
  response.end();
}

export function startMockOpenAiServer(options: MockOpenAiServerOptions = {}): Promise<MockOpenAiServer> {
  return startMockHttp<CapturedOpenAiRequest>(
    "/v1/responses",
    request => ({
      ...request,
      input: string(request.body.input) ?? (Array.isArray(request.body.input) ? request.body.input : undefined),
    }),
    async (request, response, index) => {
      if (options.expectedApiKey !== undefined && request.authHeader !== `Bearer ${options.expectedApiKey}`) {
        sendJson(response, 401, {
          error: { message: "Invalid credentials", type: "invalid_request_error", param: null, code: "invalid_api_key" },
        });
        return;
      }
      const reply = await options.handler?.(request) ?? script(request, options.serverTag ?? "openai");
      respond(response, request, reply, index);
    },
    (response, status, message) => sendJson(response, status, {
      error: { message, type: status === 500 ? "server_error" : "invalid_request_error", param: null, code: null },
    }),
  );
}
