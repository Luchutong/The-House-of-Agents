import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";

export type JsonObject = Record<string, unknown>;

export interface CapturedModelRequest {
  path: string;
  headers: IncomingHttpHeaders;
  authHeader: string | undefined;
  model: string | undefined;
  tools: string[];
  body: JsonObject;
  timestamp: number;
}

export type MockModelReply =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; namespace?: string; arguments: JsonObject };

export interface MockModelServer<Request extends CapturedModelRequest> {
  /** Loopback origin, without a trailing slash or API version path. */
  baseUrl: string;
  capturedRequests: Request[];
  close(): Promise<void>;
}

export function object(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function string(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function matchingTool(tools: string[], query: string): string | undefined {
  return tools.find(name => name === query) ?? tools.find(name => name.includes(query));
}

export function sendJson(response: ServerResponse, status: number, body: JsonObject): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

export function startEvents(response: ServerResponse): (event: string, data: JsonObject) => void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
  });
  return (event, data) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export async function startMockHttp<Request extends CapturedModelRequest>(
  route: string,
  capture: (request: CapturedModelRequest) => Request,
  reply: (request: Request, response: ServerResponse, index: number) => void | Promise<void>,
  error: (response: ServerResponse, status: number, message: string) => void,
): Promise<MockModelServer<Request>> {
  const capturedRequests: Request[] = [];
  const server = createServer(async (incoming, response) => {
    try {
      const timestamp = Date.now();
      const path = (incoming.url ?? "/").split("?", 1)[0] ?? "/";
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body: JsonObject = {};
      let invalidBody = false;
      if (rawBody) {
        try {
          const parsed: unknown = JSON.parse(rawBody);
          body = object(parsed);
          invalidBody = body !== parsed;
        } catch {
          invalidBody = true;
        }
      }
      const request = capture({
        path,
        headers: incoming.headers,
        authHeader: incoming.headers.authorization,
        model: string(body.model),
        tools: array(body.tools).flatMap(tool => {
          const obj = object(tool);
          const name = string(obj.name);
          if (obj.type === "namespace" && name !== undefined) {
            return array(obj.tools).flatMap(child => {
              const childName = string(object(child).name);
              return childName === undefined ? [] : [`${name}__${childName}`];
            });
          }
          return name === undefined ? [] : [name];
        }),
        body,
        timestamp,
      });
      const index = capturedRequests.push(request);
      if (incoming.method !== "POST" || path !== route) {
        error(response, 404, "Unknown API route");
      } else if (invalidBody || !rawBody) {
        error(response, 400, "Expected a JSON object");
      } else {
        await reply(request, response, index);
      }
    } catch {
      if (response.headersSent) response.destroy();
      else error(response, 500, "Mock server handler failed");
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    capturedRequests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => {
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      });
      server.closeAllConnections();
    }),
  };
}
