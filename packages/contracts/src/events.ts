import type {
  AgentCliInfo,
  ApprovalRequest,
  McpServiceRuntime,
  McpVerificationReport,
  QueuedSessionMessage,
  Session,
  SessionActivity,
  SessionMessage,
  TerminalSessionInfo,
  TokenUsageSummary,
  ToolCallRecord,
  Workspace,
} from "./domain.js";

export type ServerEvent =
  | { type: "workspace.updated"; workspace: Workspace }
  | { type: "workspace.closed"; workspaceId: string; reclaimedPids: number[] }
  | { type: "session.updated"; session: Session }
  | { type: "session.active_turn_count"; count: number }
  | { type: "session.message.created"; sessionId: string; message: SessionMessage }
  | {
      type: "session.message.delta";
      sessionId: string;
      messageId: string;
      delta: string;
      segmentId?: string;
      itemId?: string;
      separator?: string;
    }
  | {
      type: "session.message.thinking_delta";
      sessionId: string;
      messageId: string;
      offset: number;
      delta: string;
      segmentId?: string;
      itemId?: string;
      segmentOffset?: number;
      segmentDelta?: string;
    }
  | {
      type: "session.activity";
      sessionId: string;
      activity: SessionActivity | null;
    }
  | {
      type: "session.tool_call.updated";
      sessionId: string;
      messageId: string;
      toolCall: ToolCallRecord;
    }
  | {
      type: "session.message.completed";
      sessionId: string;
      message: SessionMessage;
    }
  | {
      type: "session.token_usage";
      sessionId: string;
      usage: TokenUsageSummary;
    }
  | {
      type: "session.mcp.report";
      sessionId: string;
      report: McpVerificationReport;
    }
  | { type: "approval.created"; approval: ApprovalRequest }
  | { type: "approval.updated"; approval: ApprovalRequest }
  | { type: "terminal.created"; terminal: TerminalSessionInfo }
  | { type: "terminal.output"; terminalId: string; workspaceId: string; data: string }
  | { type: "terminal.exited"; terminalId: string; workspaceId: string; exitCode: number | null }
  | { type: "mcp.service.updated"; service: McpServiceRuntime }
  | { type: "mcp.service.log"; mcpServerId: string; line: string }
  | { type: "agent.maintenance.updated"; agent: AgentCliInfo }
  | { type: "session.queue.updated"; sessionId: string; queuedMessages: QueuedSessionMessage[] };

export type ClientEvent =
  | { type: "terminal.input"; terminalId: string; data: string }
  | { type: "terminal.resize"; terminalId: string; cols: number; rows: number };
