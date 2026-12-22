import {
  ArrowUpCircle,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  FileJson,
  FlaskConical,
  Loader2,
  MonitorCog,
  Network,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  SUPPORTED_REASONING_EFFORTS,
  checkAgentProtocolCompatibility,
  resolveModelReasoningProfile,
  type AgentType,
  type AuthScheme,
  type CreateMcpServerInput,
  type McpLocalServiceConfig,
  type McpServerDef,
  type McpTransportType,
  type ModelConnection,
  type ModelProtocol,
  type ReasoningEffort,
  type TestModelConnectionResult,
  type WslState,
} from "@hoa/contracts";
import { api } from "../api/client";
import {
  MODEL_PROVIDER_PRESETS,
  PRESET_CATEGORY_LABELS,
  type ModelProviderPreset,
  type PresetCategory,
} from "../config/modelPresets";
import { cn } from "../lib/cn";
import { agentName, protocolLabel, reasoningLabel, useWorkbench, type SettingsTab } from "../state";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { Badge, Button, Input, ModalShell, Switch } from "./ui/primitives";

function parseMcpArgs(input: string): string[] {
  const args: string[] = [];
  // Read whitespace, unquoted text, quoted text, and escapes in order.
  const tokens = /\s+|[^\s"'\\]+|'([^']*)'|"((?:[^"\\]|\\["\\]|\\(?!["\\]))*)"|\\([\s"'\\])|\\/gy;
  let arg: string | undefined;
  while (tokens.lastIndex < input.length) {
    const token = tokens.exec(input);
    if (!token) throw new Error("启动参数中的引号未闭合。");
    if (/^\s/.test(token[0])) {
      if (arg !== undefined) args.push(arg);
      arg = undefined;
    } else {
      const part = token[1] ?? token[2]?.replace(/\\(["\\])/g, "$1") ?? token[3] ?? token[0];
      arg = (arg ?? "") + part;
    }
  }
  if (arg !== undefined) args.push(arg);
  return args;
}

function formatMcpArgs(args: string[] = []): string {
  return args.map(arg => {
    if (arg && !/[\s"'\\]/.test(arg)) return arg;
    return '"' + arg.replace(/["\\]/g, "\\$&") + '"';
  }).join(" ");
}

function parseKeyValueLines(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) throw new Error(`环境变量格式应为 KEY=VALUE：${trimmed}`);
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!/^[a-z_][a-z0-9_]*$/i.test(key)) throw new Error(`无效的环境变量名：${key}`);
    result[key] = val;
  }
  return result;
}

function formatKeyValueLines(record?: Record<string, string>): string {
  if (!record) return "";
  return Object.entries(record).map(([k, v]) => `${k}=${v}`).join("\n");
}

const SENSITIVE_KEY_RE = /(?:key|token|secret|password|passwd|auth|credential|cookie)/i;

function parseMcpJsonImport(raw: string): CreateMcpServerInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("JSON 格式无效，请粘贴标准 mcpServers JSON 配置。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON 根节点必须是对象。");
  }
  const obj = parsed as Record<string, unknown>;
  let rawEntries: Array<[string, unknown]>;
  if (obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)) {
    rawEntries = Object.entries(obj.mcpServers as Record<string, unknown>);
  } else if (typeof obj.name === "string" && (typeof obj.command === "string" || typeof obj.url === "string" || typeof obj.serverUrl === "string" || typeof obj.httpUrl === "string")) {
    rawEntries = [[obj.name, obj]];
  } else {
    rawEntries = Object.entries(obj);
  }
  if (rawEntries.length === 0) {
    throw new Error("未找到可导入的 MCP 服务定义（支持 { \"mcpServers\": { ... } } 格式）。");
  }

  const seenNames = new Set<string>();
  return rawEntries.map(([rawName, rawCfg]) => {
    const name = rawName.trim();
    if (!name) throw new Error("MCP 服务名称不能为空。");
    if (seenNames.has(name)) throw new Error(`JSON 中存在重复的服务名称："${name}"。`);
    seenNames.add(name);
    if (!rawCfg || typeof rawCfg !== "object" || Array.isArray(rawCfg)) {
      throw new Error(`服务 "${name}" 的配置必须是 JSON 对象。`);
    }
    const cfg = rawCfg as Record<string, unknown>;
    const rawType = String(cfg.type ?? cfg.transport ?? "").trim().toLowerCase();
    const rawUrl = typeof cfg.url === "string"
      ? cfg.url
      : typeof cfg.serverUrl === "string"
        ? cfg.serverUrl
        : typeof cfg.httpUrl === "string"
          ? cfg.httpUrl
          : "";
    const trimmedUrl = rawUrl.trim();
    const trimmedCmd = typeof cfg.command === "string" ? cfg.command.trim() : "";
    const hasUrl = trimmedUrl.length > 0;
    const hasCmd = trimmedCmd.length > 0;
    let transport: McpTransportType;
    if (rawType === "sse") {
      transport = "sse";
    } else if (rawType === "http" || rawType === "streamable-http" || rawType === "streamable_http") {
      transport = "http";
    } else if (rawType === "stdio") {
      transport = "stdio";
    } else if (!rawType) {
      if (hasUrl && !hasCmd) transport = "http";
      else if (hasCmd) transport = "stdio";
      else throw new Error(`服务 "${name}" 缺少 command 或 url 字段。`);
    } else {
      throw new Error(`服务 "${name}" 声明了不支持的协议类型 "${rawType}"（仅支持 stdio / http / sse）。`);
    }
    if (transport === "stdio" && !hasCmd) {
      throw new Error(`服务 "${name}" 为 stdio 协议，但缺少 command 字段。`);
    }
    if (transport !== "stdio") {
      if (!hasUrl) throw new Error(`服务 "${name}" 为 ${transport} 协议，但缺少 url 字段。`);
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(trimmedUrl);
      } catch {
        throw new Error(`服务 "${name}" 的 URL 无效：${trimmedUrl}`);
      }
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(`服务 "${name}" 的 URL 必须使用 http:// 或 https:// 协议。`);
      }
    }

    const env: Record<string, string> = {};
    const secretEnv: Record<string, string> = {};
    if (cfg.env !== undefined) {
      if (!cfg.env || typeof cfg.env !== "object" || Array.isArray(cfg.env)) {
        throw new Error(`服务 "${name}" 的 env 字段必须是键值对对象。`);
      }
      for (const [k, v] of Object.entries(cfg.env as Record<string, unknown>)) {
        if (typeof v !== "string") throw new Error(`服务 "${name}" 的环境变量 "${k}" 必须是字符串。`);
        if (!/^[a-z_][a-z0-9_]*$/i.test(k)) throw new Error(`服务 "${name}" 含无效环境变量名 "${k}"。`);
        if (SENSITIVE_KEY_RE.test(k)) secretEnv[k] = v;
        else env[k] = v;
      }
    }
    if (cfg.headers !== undefined) {
      if (!cfg.headers || typeof cfg.headers !== "object" || Array.isArray(cfg.headers)) {
        throw new Error(`服务 "${name}" 的 headers 字段必须是对象。`);
      }
      for (const [hk, hv] of Object.entries(cfg.headers as Record<string, unknown>)) {
        if (hk.toLowerCase() === "authorization" && typeof hv === "string") {
          const m = /^Bearer\s+(.+)$/i.exec(hv.trim());
          if (!m?.[1]) throw new Error(`服务 "${name}" 的 Authorization 头仅支持 Bearer Token 格式。`);
          secretEnv.MCP_BEARER_TOKEN = m[1].trim();
        } else {
          throw new Error(`服务 "${name}" 的自定义请求头 "${hk}" 暂不支持自动导入，请检查服务端鉴权方式。`);
        }
      }
    }

    if (cfg.args !== undefined && (!Array.isArray(cfg.args) || cfg.args.some(a => typeof a !== "string"))) {
      throw new Error(`服务 "${name}" 的 args 字段必须是字符串数组。`);
    }
    const args = Array.isArray(cfg.args) ? (cfg.args as string[]) : [];
    return {
      name,
      description: typeof cfg.description === "string" ? cfg.description : "",
      transport,
      ...(transport === "stdio"
        ? { command: trimmedCmd, args }
        : { url: trimmedUrl }),
      ...(Object.keys(env).length ? { env } : {}),
      ...(Object.keys(secretEnv).length ? { secretEnv } : {}),
    };
  });
}

type McpAddMode = "protocol" | "json" | "local";

type McpFormFields = Pick<McpServerDef, "name" | "description" | "transport" | "command" | "url" | "serviceConfig">
  & Partial<Pick<McpServerDef, "args" | "env">>;

const mcpServiceBadges = {
  stopped: { label: "已停止", tone: "neutral" },
  starting: { label: "启动中…", tone: "accent" },
  running: { label: "运行中", tone: "success" },
  error: { label: "异常", tone: "danger" },
} as const;

const mcpServiceActions = {
  start: api.startMcpService,
  stop: api.stopMcpService,
  restart: api.restartMcpService,
};

const agentInstallMethodLabels: Record<string, string> = {
  native: "官方原生安装",
  "npm-global": "npm 全局",
  "pnpm-global": "pnpm 全局",
  "bun-global": "Bun 全局",
  "yarn-global": "Yarn 全局",
  homebrew: "Homebrew",
  unknown: "自定义路径",
  "not-installed": "未安装",
};

export function SettingsModal({
  open,
  tab,
  onTabChange,
  onClose,
}: {
  open: boolean;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
}) {
  const {
    data,
    appearance,
    updateAppearance,
    notificationMode,
    persistDrafts,
    updateDraftPersistence,
    updateNotificationMode,
    refresh,
    report,
    reconnectBackend,
    confirm,
  } = useWorkbench();

  // Model form state (create or edit)
  const [modelFormOpen, setModelFormOpen] = useState(false);
  const [editingModelId, setEditingModelId] = useState<string | null>(null);
  const [presetCategory, setPresetCategory] = useState<PresetCategory | "all">("all");
  const [selectedPreset, setSelectedPreset] = useState<ModelProviderPreset | null>(null);
  const [mName, setMName] = useState("");
  const [mBaseUrl, setMBaseUrl] = useState("");
  const [mProtocol, setMProtocol] = useState<ModelProtocol>("anthropic-messages");
  const [mModelId, setMModelId] = useState("");
  const [mAuthScheme, setMAuthScheme] = useState<AuthScheme>("bearer");
  const [mApiKey, setMApiKey] = useState("");
  const [mContextWindow, setMContextWindow] = useState("128000");
  const [mSupportsReasoning, setMSupportsReasoning] = useState(true);
  const [mCustomEffortsEnabled, setMCustomEffortsEnabled] = useState(false);
  const [mCustomEfforts, setMCustomEfforts] = useState<ReasoningEffort[]>(["low", "medium", "high"]);
  const [mCustomDefaultEffort, setMCustomDefaultEffort] = useState<ReasoningEffort>("medium");
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestModelConnectionResult>>({});

  // MCP form state
  const [addingMcp, setAddingMcp] = useState(false);
  const [mcpAddMode, setMcpAddMode] = useState<McpAddMode>("protocol");
  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [sName, setSName] = useState("");
  const [sDesc, setSDesc] = useState("");
  const [sTransport, setSTransport] = useState<McpTransportType>("stdio");
  const [sCommand, setSCommand] = useState("");
  const [sArgs, setSArgs] = useState("");
  const [sUrl, setSUrl] = useState("");
  const [sEnvText, setSEnvText] = useState("");
  const [sSecretEnvText, setSSecretEnvText] = useState("");
  const [sBearerToken, setSBearerToken] = useState("");
  const [sServiceEnabled, setSServiceEnabled] = useState(false);
  const [sServiceCmd, setSServiceCmd] = useState("");
  const [sServiceArgs, setSServiceArgs] = useState("");
  const [sServiceCwd, setSServiceCwd] = useState("");
  const [sServiceHealthUrl, setSServiceHealthUrl] = useState("");
  const [sServiceAutoStart, setSServiceAutoStart] = useState(false);
  const [sServiceEnv, setSServiceEnv] = useState<McpLocalServiceConfig["env"]>();
  const [mcpJsonText, setMcpJsonText] = useState("");
  const [mcpJsonPreview, setMcpJsonPreview] = useState<CreateMcpServerInput[] | null>(null);
  const [mcpJsonError, setMcpJsonError] = useState("");
  const [projectPath, setProjectPath] = useState("");
  const [projectPort, setProjectPort] = useState("8765");
  const [detectionNotes, setDetectionNotes] = useState<string[]>([]);
  const [detectingMcp, setDetectingMcp] = useState(false);
  const [savingMcp, setSavingMcp] = useState(false);
  const [pendingServiceActions, setPendingServiceActions] = useState<Set<string>>(() => new Set());
  const [expandedLogIds, setExpandedLogIds] = useState<Set<string>>(() => new Set());
  const mcpFormRef = useRef<HTMLDivElement>(null);
  const mcpFormBusy = detectingMcp || savingMcp;

  // Electron WSL state & Agent CLI manual maintenance state
  const [wslState, setWslState] = useState<WslState | null>(null);
  const [busyWsl, setBusyWsl] = useState(false);
  const [checkingAgentUpdates, setCheckingAgentUpdates] = useState(false);
  const [busyAgentAction, setBusyAgentAction] = useState<AgentType | null>(null);
  const [expandedAgentLogIds, setExpandedAgentLogIds] = useState<Set<AgentType>>(() => new Set());

  const handleCheckAgentUpdates = async (force = true) => {
    setCheckingAgentUpdates(true);
    try {
      await api.checkAgentUpdates({ force });
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setCheckingAgentUpdates(false);
    }
  };

  const handleUpdateAgentCli = async (agentType: AgentType, commandPreview: string | null | undefined) => {
    const label = agentName(agentType);
    const ok = await confirm(
      `更新 ${label} CLI`,
      commandPreview
        ? `即将执行升级命令：\n${commandPreview}\n\n若有该 Agent 正在运行的会话将被自动拦截保护。确认开始更新吗？`
        : `确认开始更新 ${label} CLI 吗？`,
      "开始更新",
    );
    if (!ok) return;
    setBusyAgentAction(agentType);
    setExpandedAgentLogIds(prev => new Set(prev).add(agentType));
    try {
      const updated = await api.updateAgent(agentType);
      await refresh();
      if (updated.maintenance?.phase === "failed" && updated.maintenance.error) {
        report(`${label} 更新失败：${updated.maintenance.error}`);
      }
    } catch (err) {
      report(err);
    } finally {
      setBusyAgentAction(null);
    }
  };

  const handleInstallAgentCli = async (agentType: AgentType, commandPreview: string | null | undefined) => {
    const label = agentName(agentType);
    const ok = await confirm(
      `安装 ${label} CLI`,
      commandPreview
        ? `即将执行官方安装命令：\n${commandPreview}\n\n此操作将访问官方安装源并写入本机用户目录，确认继续吗？`
        : `确认安装 ${label} CLI 吗？`,
      "开始安装",
    );
    if (!ok) return;
    setBusyAgentAction(agentType);
    setExpandedAgentLogIds(prev => new Set(prev).add(agentType));
    try {
      const updated = await api.installAgent(agentType);
      await refresh();
      if (updated.maintenance?.phase === "failed" && updated.maintenance.error) {
        report(`${label} 安装失败：${updated.maintenance.error}`);
      }
    } catch (err) {
      report(err);
    } finally {
      setBusyAgentAction(null);
    }
  };

  useEffect(() => {
    if (!open || !window.hoaDesktop) return;
    void window.hoaDesktop.getWslState().then(setWslState).catch(() => undefined);
  }, [open]);

  useEffect(() => {
    if (open && tab === "mcp" && addingMcp) {
      mcpFormRef.current?.scrollIntoView({ block: "start" });
    }
  }, [open, tab, addingMcp, editingMcpId]);

  const formPreviewAgent: AgentType = mProtocol === "openai-responses" ? "codex" : "claude-code";
  const detectedReasoningProfile = resolveModelReasoningProfile({
    agentType: formPreviewAgent,
    modelId: mModelId,
    baseUrl: mBaseUrl,
  });

  const applyPreset = (preset: ModelProviderPreset) => {
    setSelectedPreset(preset);
    setMName(preset.name);
    setMBaseUrl(preset.baseUrl);
    setMProtocol(preset.protocol);
    setMAuthScheme(preset.authScheme);
    setMModelId(preset.defaultModelId);
    setMContextWindow(String(preset.contextWindow));
    const autoProfile = resolveModelReasoningProfile({
      agentType: preset.protocol === "openai-responses" ? "codex" : "claude-code",
      modelId: preset.defaultModelId,
      baseUrl: preset.baseUrl,
    });
    setMSupportsReasoning(autoProfile.supportsReasoning);
    setMCustomEffortsEnabled(false);
    setMCustomEfforts(autoProfile.efforts.length > 0 ? [...autoProfile.efforts] : ["low", "medium", "high"]);
    setMCustomDefaultEffort(autoProfile.defaultEffort);
  };

  const openAddModel = () => {
    setEditingModelId(null);
    setMApiKey("");
    setPresetCategory("all");
    applyPreset(MODEL_PROVIDER_PRESETS[0]!);
    setModelFormOpen(true);
  };

  const openEditModel = (model: ModelConnection) => {
    setEditingModelId(model.id);
    setSelectedPreset(null);
    setMName(model.name);
    setMBaseUrl(model.baseUrl);
    setMProtocol(model.protocol);
    setMAuthScheme(model.authScheme);
    setMModelId(model.modelId);
    setMContextWindow(String(model.contextWindow));
    const explicitEfforts = model.capabilities.supportedReasoningEfforts;
    const autoProfile = resolveModelReasoningProfile({
      agentType: model.protocol === "openai-responses" ? "codex" : "claude-code",
      modelId: model.modelId,
      baseUrl: model.baseUrl,
    });
    setMSupportsReasoning(model.supportsReasoning);
    setMCustomEffortsEnabled(Boolean(explicitEfforts && explicitEfforts.length > 0));
    setMCustomEfforts(
      explicitEfforts && explicitEfforts.length > 0
        ? [...explicitEfforts]
        : autoProfile.efforts.length > 0
          ? [...autoProfile.efforts]
          : ["low", "medium", "high"],
    );
    setMCustomDefaultEffort(model.capabilities.defaultReasoningEffort ?? autoProfile.defaultEffort);
    setMApiKey("");
    setModelFormOpen(true);
  };

  const handleSaveModel = async (e: React.FormEvent) => {
    e.preventDefault();
    const cliAllowed = SUPPORTED_REASONING_EFFORTS[formPreviewAgent];
    const effectiveCustomEfforts = mCustomEfforts.filter(level => cliAllowed.includes(level));
    const customPayload =
      mCustomEffortsEnabled && effectiveCustomEfforts.length > 0
        ? {
            supportedReasoningEfforts: effectiveCustomEfforts,
            defaultReasoningEffort: effectiveCustomEfforts.includes(mCustomDefaultEffort)
              ? mCustomDefaultEffort
              : effectiveCustomEfforts[0]!,
          }
        : {
            supportedReasoningEfforts: null,
            defaultReasoningEffort: null,
          };
    try {
      if (editingModelId) {
        await api.updateModel(editingModelId, {
          name: mName.trim(),
          baseUrl: mBaseUrl.trim(),
          protocol: mProtocol,
          modelId: mModelId.trim(),
          authScheme: mAuthScheme,
          contextWindow: Number(mContextWindow) || 128000,
          supportsReasoning: mSupportsReasoning,
          ...customPayload,
          ...(mApiKey.trim() ? { apiKey: mApiKey.trim() } : {}),
        });
      } else {
        await api.createModel({
          name: mName.trim(),
          baseUrl: mBaseUrl.trim(),
          protocol: mProtocol,
          modelId: mModelId.trim(),
          authScheme: mAuthScheme,
          apiKey: mApiKey.trim(),
          contextWindow: Number(mContextWindow) || 128000,
          supportsReasoning: mSupportsReasoning,
          ...(customPayload.supportedReasoningEfforts
            ? {
                supportedReasoningEfforts: customPayload.supportedReasoningEfforts,
                defaultReasoningEffort: customPayload.defaultReasoningEffort,
              }
            : {}),
        });
      }
      setModelFormOpen(false);
      setEditingModelId(null);
      setMApiKey("");
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleDeleteModel = async (id: string, name: string) => {
    const ok = await confirm(`删除模型连接「${name}」`, "将同时从本机加密密钥库中删除其 API Key。", "删除", true);
    if (!ok) return;
    try {
      await api.deleteModel(id);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleTestModel = async (id: string, agentType: AgentType) => {
    const key = `${id}:${agentType}`;
    setTestingKey(key);
    try {
      const res = await api.testModel(id, { agentType });
      setTestResults(prev => ({ ...prev, [id]: res }));
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setTestingKey(null);
    }
  };

  const fillMcpFields = (server?: McpFormFields) => {
    setSName(server?.name ?? "");
    setSDesc(server?.description ?? "");
    setSTransport(server?.transport ?? "stdio");
    setSCommand(server?.command ?? "");
    setSArgs(formatMcpArgs(server?.args));
    setSUrl(server?.url ?? "");
    setSEnvText(formatKeyValueLines(server?.env));
    setSSecretEnvText("");
    setSBearerToken("");
    const service = server?.serviceConfig;
    setSServiceEnabled(Boolean(service?.command));
    setSServiceCmd(service?.command ?? "");
    setSServiceArgs(formatMcpArgs(service?.args));
    setSServiceCwd(service?.cwd ?? "");
    setSServiceHealthUrl(service?.healthUrl ?? "");
    setSServiceAutoStart(service?.autoStart ?? false);
    setSServiceEnv(service?.env);
  };

  const openMcpForm = (server?: McpServerDef, initialMode: McpAddMode = "protocol") => {
    fillMcpFields(server);
    setEditingMcpId(server?.id ?? null);
    setMcpAddMode(server ? "protocol" : initialMode);
    setDetectionNotes([]);
    setMcpJsonText("");
    setMcpJsonPreview(null);
    setMcpJsonError("");
    setAddingMcp(true);
  };

  const closeMcpForm = () => {
    setAddingMcp(false);
    setEditingMcpId(null);
  };

  const handleDetectMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    const path = projectPath.trim();
    if (!path || mcpFormBusy) return;
    setDetectingMcp(true);
    setDetectionNotes([]);
    try {
      const result = await api.detectLocalMcp({ path, port: projectPort ? Number(projectPort) : undefined });
      setDetectionNotes(result.notes.length ? result.notes : [result.detected ? "已识别项目配置。" : "未识别到 MCP 项目配置。"]);
      if (result.detected) {
        fillMcpFields({ ...result, name: result.suggestedName, description: result.suggestedDescription });
        setMcpAddMode("protocol");
      }
    } catch (err) {
      report(err);
    } finally {
      setDetectingMcp(false);
    }
  };

  const handlePreviewMcpJson = () => {
    try {
      const list = parseMcpJsonImport(mcpJsonText);
      setMcpJsonPreview(list);
      setMcpJsonError("");
    } catch (err) {
      setMcpJsonPreview(null);
      setMcpJsonError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportMcpJson = async () => {
    if (mcpFormBusy) return;
    let list = mcpJsonPreview;
    if (!list) {
      try {
        list = parseMcpJsonImport(mcpJsonText);
        setMcpJsonPreview(list);
        setMcpJsonError("");
      } catch (err) {
        setMcpJsonError(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    setSavingMcp(true);
    let importedCount = 0;
    const remaining: CreateMcpServerInput[] = [];
    const failedNames: string[] = [];
    let firstError: unknown;
    try {
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i]!;
        try {
          await api.createServer(item);
          importedCount += 1;
        } catch (err) {
          if (firstError === undefined) firstError = err;
          failedNames.push(item.name);
          remaining.push(item);
        }
      }
      if (importedCount > 0) await refresh();
      if (remaining.length === 0) {
        closeMcpForm();
      } else {
        setMcpJsonPreview(remaining);
        const msg = firstError instanceof Error ? firstError.message : String(firstError);
        setMcpJsonError(
          `已导入 ${importedCount} 项，剩余 ${remaining.length} 项失败（${failedNames.join("、")}）：${msg}`,
        );
      }
    } finally {
      setSavingMcp(false);
    }
  };

  const handleSaveMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (mcpFormBusy) return;
    setSavingMcp(true);
    try {
      const existing = data.mcpServers.find(server => server.id === editingMcpId);
      const isRemoteTransport = sTransport !== "stdio";
      let serviceConfig: McpLocalServiceConfig | null | undefined;
      if (isRemoteTransport && sServiceEnabled) {
        serviceConfig = {
          command: sServiceCmd.trim(),
          args: parseMcpArgs(sServiceArgs),
          cwd: sServiceCwd.trim() || undefined,
          healthUrl: sServiceHealthUrl.trim() || undefined,
          autoStart: sServiceAutoStart,
          env: sServiceEnv,
        };
      } else if (existing?.serviceConfig) {
        serviceConfig = null;
      }
      const env = !isRemoteTransport ? parseKeyValueLines(sEnvText) : undefined;
      let secretEnv: Record<string, string> | undefined;
      if (!isRemoteTransport && sSecretEnvText.trim()) {
        secretEnv = parseKeyValueLines(sSecretEnvText);
      } else if (isRemoteTransport && sBearerToken.trim()) {
        secretEnv = { MCP_BEARER_TOKEN: sBearerToken.trim() };
      }
      const input: CreateMcpServerInput = {
        name: sName.trim(),
        description: sDesc.trim(),
        transport: sTransport,
        ...(sTransport === "stdio"
          ? { command: sCommand.trim(), args: parseMcpArgs(sArgs), env }
          : { url: sUrl.trim() }),
        ...(secretEnv ? { secretEnv } : {}),
        serviceConfig,
      };
      if (editingMcpId) await api.updateServer(editingMcpId, input);
      else await api.createServer(input);
      closeMcpForm();
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setSavingMcp(false);
    }
  };

  const handleDeleteMcp = async (id: string, name: string) => {
    const ok = await confirm(`删除 MCP「${name}」`, "将从全局资源库和工作区授权列表中移除该服务。", "删除", true);
    if (!ok) return;
    try {
      await api.deleteServer(id);
      if (editingMcpId === id) closeMcpForm();
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleMcpServiceAction = async (id: string, action: keyof typeof mcpServiceActions) => {
    const key = id + ":" + action;
    if (pendingServiceActions.has(key)) return;
    setPendingServiceActions(prev => new Set(prev).add(key));
    try {
      await mcpServiceActions[action](id);
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setPendingServiceActions(prev => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  };

  const toggleMcpLogs = (id: string) => {
    setExpandedLogIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSwitchDistro = async (distro: string) => {
    if (!window.hoaDesktop) return;
    setBusyWsl(true);
    try {
      const next = await window.hoaDesktop.setWslDistro(distro);
      setWslState(next);
      reconnectBackend();
    } catch (err) {
      report(err);
    } finally {
      setBusyWsl(false);
    }
  };

  const visiblePresets =
    presetCategory === "all"
      ? MODEL_PROVIDER_PRESETS
      : MODEL_PROVIDER_PRESETS.filter(p => p.category === presetCategory);

  const navItems = [
    { id: "models" as const, label: "模型连接", icon: Cpu, count: data.modelConnections.length },
    { id: "mcp" as const, label: "MCP 资源库", icon: Network, count: data.mcpServers.length },
    { id: "appearance" as const, label: "外观与主题", icon: Palette },
    { id: "environment" as const, label: "WSL2 与环境", icon: MonitorCog },
  ];

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="工作台设置"
      subtitle="全局资源仅在本机存储，不发起云同步、账户登录或遥测请求"
      widthClass="max-w-4xl"
      bodyClassName="p-0 flex min-h-[540px] max-h-[78vh] overflow-hidden"
    >
      {/* Left navigation rail */}
      <nav className="w-48 shrink-0 space-y-1 border-r border-[var(--border)] bg-[var(--sidebar)]/70 p-3">
        {navItems.map(item => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onTabChange(item.id)}
              className={cn(
                "flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-[12.5px] font-medium transition-colors cursor-pointer",
                active
                  ? "bg-[var(--sidebar-row-active)] text-[var(--foreground)]"
                  : "text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
              )}
            >
              <span className="flex items-center gap-2">
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </span>
              {item.count !== undefined && (
                <span className="font-mono-code text-[11px] opacity-70">{item.count}</span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Right settings content */}
      <div className="min-w-0 flex-1 overflow-y-auto p-5">
        {tab === "models" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--foreground)]">外部模型连接</h3>
                <p className="mt-0.5 text-[12px] text-[var(--muted-foreground)]">
                  参考 CC Switch 预设常见厂商端点，点选后填入 API Key 即可保存并在任意会话中独立切换。
                </p>
              </div>
              <Button variant="default" size="sm" onClick={() => (modelFormOpen ? setModelFormOpen(false) : openAddModel())}>
                <Plus className="h-3.5 w-3.5" />
                <span>{modelFormOpen ? "收起表单" : "添加模型连接"}</span>
              </Button>
            </div>

            {modelFormOpen && (
              <form
                onSubmit={e => void handleSaveModel(e)}
                className="space-y-4 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-4"
              >
                {/* CC Switch-style Vendor Preset Selector (shown when creating) */}
                {!editingModelId && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--foreground)]">
                        <Sparkles className="h-3.5 w-3.5 text-[#51a2ff]" />
                        <span>选择预设厂商（点选自动填充接口与默认模型）</span>
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {(["all", "cn_official", "aggregator", "codex", "custom"] as const).map(cat => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setPresetCategory(cat)}
                            className={cn(
                              "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                              presetCategory === cat
                                ? "bg-[var(--accent)] text-white"
                                : "bg-[var(--canvas)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                            )}
                          >
                            {PRESET_CATEGORY_LABELS[cat]}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid max-h-44 grid-cols-2 gap-1.5 overflow-y-auto pr-0.5 sm:grid-cols-3">
                      {visiblePresets.map(preset => {
                        const active = selectedPreset?.id === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyPreset(preset)}
                            className={cn(
                              "flex flex-col items-start rounded-lg border px-2.5 py-2 text-left transition-colors cursor-pointer",
                              active
                                ? "border-[var(--accent)] bg-[var(--accent)]/12"
                                : "border-[var(--border)] bg-[var(--canvas)] hover:border-[var(--border-strong)] hover:bg-[var(--sidebar-row-hover)]",
                            )}
                          >
                            <div className="flex w-full items-center justify-between gap-1">
                              <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--foreground)]">
                                <span
                                  className="h-2 w-2 shrink-0 rounded-full"
                                  style={{ backgroundColor: preset.accentColor }}
                                />
                                <span className="truncate">{preset.name}</span>
                              </span>
                            </div>
                            <span className="mt-0.5 truncate text-[10.5px] text-[var(--muted-foreground)]">
                              {preset.vendorLabel} ·{" "}
                              {preset.protocol === "anthropic-messages"
                                ? "Claude"
                                : preset.protocol === "openai-responses"
                                  ? "Codex"
                                  : "Chat"}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {selectedPreset?.note && (
                      <p className="rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)]">
                        {selectedPreset.note}
                      </p>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>连接名称</span>
                    <Input required value={mName} onChange={e => setMName(e.target.value)} placeholder="例如 DeepSeek Competition" />
                  </label>
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>接口协议</span>
                    <select
                      value={mProtocol}
                      onChange={e => setMProtocol(e.target.value as ModelProtocol)}
                      className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[12px] text-[var(--foreground)] outline-none"
                    >
                      <option value="anthropic-messages">Anthropic Messages (Claude Code)</option>
                      <option value="openai-responses">OpenAI Responses (Codex)</option>
                      <option value="openai-chat-completions">OpenAI Chat Completions</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>API Base URL</span>
                    <Input required value={mBaseUrl} onChange={e => setMBaseUrl(e.target.value)} placeholder="https://api.example.com" className="font-mono-code text-[12px]" />
                  </label>
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>模型 ID</span>
                    <Input required value={mModelId} onChange={e => setMModelId(e.target.value)} placeholder="输入或点选推荐模型 ID" className="font-mono-code text-[12px]" />
                  </label>
                </div>

                {/* Clickable recommended model chips from preset */}
                {selectedPreset && selectedPreset.recommendedModels.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--muted-foreground)]">推荐模型：</span>
                    {selectedPreset.recommendedModels.map(modelSlug => (
                      <button
                        key={modelSlug}
                        type="button"
                        onClick={() => setMModelId(modelSlug)}
                        className={cn(
                          "rounded-md border px-2 py-0.5 font-mono-code text-[11px] transition-colors cursor-pointer",
                          mModelId === modelSlug
                            ? "border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--foreground)]"
                            : "border-[var(--border)] bg-[var(--canvas)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                        )}
                      >
                        {modelSlug}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-3">
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>鉴权方式</span>
                    <select
                      value={mAuthScheme}
                      onChange={e => setMAuthScheme(e.target.value as AuthScheme)}
                      className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[12px] text-[var(--foreground)] outline-none"
                    >
                      <option value="bearer">Bearer Token（多数国产厂商）</option>
                      <option value="api-key">x-api-key（Anthropic 标准）</option>
                    </select>
                  </label>
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>{editingModelId ? "新 API Key（留空保持不变）" : "API Key（本机加密存储）"}</span>
                    <Input
                      required={!editingModelId}
                      type="password"
                      value={mApiKey}
                      onChange={e => setMApiKey(e.target.value)}
                      placeholder={editingModelId ? "留空则不修改已保存密钥" : "粘贴你的 API Key"}
                    />
                  </label>
                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                    <span>上下文长度</span>
                    <Input value={mContextWindow} onChange={e => setMContextWindow(e.target.value)} />
                  </label>
                </div>

                {/* Model-aware Reasoning Effort Preset & Optional Override */}
                <div className="space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--foreground)]">
                        <span>思考强度档位（{detectedReasoningProfile.label}）</span>
                        {!mCustomEffortsEnabled && mSupportsReasoning && detectedReasoningProfile.efforts.length > 0 && (
                          <Badge tone="neutral">
                            {detectedReasoningProfile.efforts
                              .map(l => (l === detectedReasoningProfile.defaultEffort ? `${reasoningLabel[l]}(默认)` : reasoningLabel[l]))
                              .join(" / ")}
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--muted-foreground)]">
                        {mSupportsReasoning
                          ? mCustomEffortsEnabled
                            ? "已开启自定义档位，可按当前中转/私有模型文档勾选实际支持的思考档位。"
                            : detectedReasoningProfile.note
                          : "关闭后对话栏将隐藏思考强度切换，启动 Agent 时不再传递 effort 参数。"}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--muted-foreground)]">
                        <span>启用思考调节</span>
                        <Switch
                          checked={mSupportsReasoning}
                          onChange={checked => setMSupportsReasoning(checked)}
                          label="启用思考强度调节"
                        />
                      </label>
                    </div>
                  </div>

                  {mSupportsReasoning && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/60 pt-2">
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setMCustomEffortsEnabled(false)}
                          className={cn(
                            "rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                            !mCustomEffortsEnabled
                              ? "bg-[var(--accent)] text-white"
                              : "bg-[var(--surface)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                          )}
                        >
                          自动匹配官方预设
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (!mCustomEffortsEnabled && detectedReasoningProfile.efforts.length > 0) {
                              setMCustomEfforts([...detectedReasoningProfile.efforts]);
                              setMCustomDefaultEffort(detectedReasoningProfile.defaultEffort);
                            }
                            setMCustomEffortsEnabled(true);
                          }}
                          className={cn(
                            "rounded-md px-2 py-0.5 font-medium transition-colors cursor-pointer",
                            mCustomEffortsEnabled
                              ? "bg-[var(--accent)] text-white"
                              : "bg-[var(--surface)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                          )}
                        >
                          自定义档位
                        </button>
                      </div>

                      {mCustomEffortsEnabled && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {SUPPORTED_REASONING_EFFORTS[formPreviewAgent].map(level => {
                            const selected = mCustomEfforts.includes(level);
                            return (
                              <button
                                key={level}
                                type="button"
                                onClick={() => {
                                  setMCustomEfforts(prev => {
                                    if (prev.includes(level)) {
                                      if (prev.length <= 1) return prev;
                                      const next = prev.filter(item => item !== level);
                                      if (mCustomDefaultEffort === level) setMCustomDefaultEffort(next[0]!);
                                      return next;
                                    }
                                    return [...prev, level];
                                  });
                                }}
                                className={cn(
                                  "rounded-md border px-2 py-0.5 text-[11px] transition-colors cursor-pointer",
                                  selected
                                    ? "border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--foreground)]"
                                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                                )}
                              >
                                {reasoningLabel[level]} ({level})
                              </button>
                            );
                          })}
                          <select
                            value={
                              mCustomEfforts.includes(mCustomDefaultEffort)
                                ? mCustomDefaultEffort
                                : mCustomEfforts[0] ?? "medium"
                            }
                            onChange={e => setMCustomDefaultEffort(e.target.value as ReasoningEffort)}
                            title="默认思考档位"
                            className="h-6 rounded-md border border-[var(--border-strong)] bg-[var(--input-bg)] px-1.5 text-[11px] text-[var(--foreground)] outline-none"
                          >
                            {SUPPORTED_REASONING_EFFORTS[formPreviewAgent]
                              .filter(level => mCustomEfforts.includes(level))
                              .map(level => (
                                <option key={level} value={level}>
                                  默认：{reasoningLabel[level]}
                                </option>
                              ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setModelFormOpen(false);
                      setEditingModelId(null);
                    }}
                  >
                    取消
                  </Button>
                  <Button type="submit" variant="default" size="sm">
                    {editingModelId ? "保存修改" : "保存连接"}
                  </Button>
                </div>
              </form>
            )}

            <div className="space-y-2.5">
              {data.modelConnections.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] py-10 text-center text-[12px] text-[var(--muted-foreground)]">
                  还没有模型连接，点击右上角「添加模型连接」从预设厂商快速配置。
                </div>
              ) : (
                data.modelConnections.map(model => {
                  const testResult = testResults[model.id];
                  const compatAgents = (["claude-code", "codex"] as const).filter(
                    a => checkAgentProtocolCompatibility(a, model.protocol).compatible,
                  );
                  const cardProfile = resolveModelReasoningProfile({
                    agentType: model.protocol === "openai-responses" ? "codex" : "claude-code",
                    modelId: model.modelId,
                    baseUrl: model.baseUrl,
                    supportsReasoning: model.supportsReasoning,
                    supportedReasoningEfforts: model.capabilities.supportedReasoningEfforts,
                    defaultReasoningEffort: model.capabilities.defaultReasoningEffort,
                  });
                  return (
                    <div
                      key={model.id}
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[13px] font-semibold text-[var(--foreground)]">{model.name}</span>
                            <Badge tone="accent">{protocolLabel[model.protocol]}</Badge>
                            {cardProfile.supportsReasoning && cardProfile.efforts.length > 0 ? (
                              <Badge tone="neutral">
                                思考：{cardProfile.efforts.map(l => reasoningLabel[l] ?? l).join(" / ")}
                              </Badge>
                            ) : (
                              <Badge tone="neutral">无思考分档</Badge>
                            )}
                            {model.capabilities.streaming && model.capabilities.toolCalling && (
                              <Badge tone="success">已验证兼容</Badge>
                            )}
                          </div>
                          <div className="mt-1 truncate font-mono-code text-[11.5px] text-[var(--muted-foreground)]">
                            {model.modelId} · {model.baseUrl}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {compatAgents.map(agent => (
                            <Button
                              key={agent}
                              variant="outline"
                              size="xs"
                              disabled={testingKey === `${model.id}:${agent}`}
                              onClick={() => void handleTestModel(model.id, agent)}
                            >
                              <FlaskConical className="h-3 w-3" />
                              <span>
                                {testingKey === `${model.id}:${agent}` ? "测试中…" : `测 ${agentName(agent)}`}
                              </span>
                            </Button>
                          ))}
                          <Button
                            variant="ghost-muted"
                            size="icon-xs"
                            onClick={() => openEditModel(model)}
                            title="编辑连接"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost-muted"
                            size="icon-xs"
                            onClick={() => void handleDeleteModel(model.id, model.name)}
                            title="删除连接"
                          >
                            <Trash2 className="h-3.5 w-3.5 hover:text-rose-400" />
                          </Button>
                        </div>
                      </div>

                      {testResult && (
                        <div
                          className={cn(
                            "mt-2.5 flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11.5px]",
                            testResult.ok
                              ? "border-emerald-500/25 bg-emerald-500/[0.06] text-emerald-300"
                              : "border-rose-500/30 bg-rose-500/[0.06] text-rose-300",
                          )}
                        >
                          {testResult.ok ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <span className="min-w-0 flex-1 truncate">
                            {testResult.ok
                              ? `${agentName(testResult.agentType)} 流式 + 工具调用 + 结果回传通过 (${testResult.latencyMs}ms)`
                              : testResult.error || "兼容性测试失败"}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {tab === "mcp" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--foreground)]">全局 MCP 资源库</h3>
                <p className="mt-0.5 text-[12px] text-[var(--muted-foreground)]">
                  支持按标准协议（stdio / Streamable HTTP / SSE）登记、粘贴 MCP JSON 导入，以及为本地自建服务可选配置一键启停。
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={mcpFormBusy}
                  onClick={() => openMcpForm(undefined, "json")}
                >
                  <FileJson className="h-3.5 w-3.5" />
                  <span>JSON 导入</span>
                </Button>
                <Button
                  variant="default"
                  size="sm"
                  disabled={mcpFormBusy}
                  onClick={() => {
                    if (addingMcp && !editingMcpId && mcpAddMode === "protocol") closeMcpForm();
                    else openMcpForm(undefined, "protocol");
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>登记 MCP 服务</span>
                </Button>
              </div>
            </div>

            {addingMcp && (
              <div ref={mcpFormRef} className="space-y-3 rounded-xl border border-[var(--border-strong)] bg-[var(--surface)] p-4">
                {editingMcpId ? (
                  <h4 className="text-[13px] font-semibold text-[var(--foreground)]">编辑 MCP 服务</h4>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2.5">
                    <div className="inline-flex rounded-lg bg-[var(--canvas)] p-0.5">
                      {([
                        ["protocol", "按协议登记", Network],
                        ["json", "粘贴 JSON 导入", FileJson],
                        ["local", "本地自建服务扫描", ScanSearch],
                      ] as const).map(([mode, label, Icon]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setMcpAddMode(mode)}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer",
                            mcpAddMode === mode
                              ? "bg-[var(--surface-raised)] text-[var(--foreground)] shadow-xs"
                              : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {!editingMcpId && mcpAddMode === "json" ? (
                  <div className="space-y-3">
                    <p className="text-[11.5px] text-[var(--muted-foreground)]">
                      直接粘贴 Claude Code / Codex / Cursor 等标准 <code className="font-mono-code">mcpServers</code> JSON（支持 <code className="font-mono-code">stdio</code>、<code className="font-mono-code">http</code>、<code className="font-mono-code">sse</code> 及 Bearer Token / 敏感环境变量自动加密）。
                    </p>
                    <textarea
                      rows={7}
                      value={mcpJsonText}
                      onChange={e => {
                        setMcpJsonText(e.target.value);
                        setMcpJsonPreview(null);
                        setMcpJsonError("");
                      }}
                      placeholder={'{\n  "mcpServers": {\n    "ida-pro": { "type": "sse", "url": "http://127.0.0.1:13337/sse" },\n    "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"] }\n  }\n}'}
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] p-2.5 font-mono-code text-[11.5px] leading-relaxed text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]/60 outline-none focus:border-[var(--accent)]"
                    />
                    {mcpJsonError && (
                      <p className="text-[11.5px] text-rose-400">{mcpJsonError}</p>
                    )}
                    {mcpJsonPreview && mcpJsonPreview.length > 0 && (
                      <div className="space-y-1.5 rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-2.5">
                        <div className="text-[11px] font-medium text-[var(--foreground)]">
                          已解析 {mcpJsonPreview.length} 个 MCP 服务：
                        </div>
                        {mcpJsonPreview.map(item => (
                          <div key={item.name} className="flex items-center justify-between gap-2 text-[11.5px]">
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="font-mono-code font-semibold text-[var(--foreground)]">{item.name}</span>
                              <Badge tone="accent">{item.transport}</Badge>
                              <span className="truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
                                {item.transport === "stdio"
                                  ? [item.command, ...(item.args ?? [])].join(" ")
                                  : item.url}
                              </span>
                            </div>
                            {item.secretEnv && Object.keys(item.secretEnv).length > 0 && (
                              <Badge tone="success">含加密凭证</Badge>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <Button variant="outline" size="sm" onClick={closeMcpForm}>
                        取消
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!mcpJsonText.trim() || mcpFormBusy}
                        onClick={handlePreviewMcpJson}
                      >
                        解析预览
                      </Button>
                      <Button
                        variant="default"
                        size="sm"
                        disabled={!mcpJsonText.trim() || mcpFormBusy}
                        onClick={() => void handleImportMcpJson()}
                      >
                        {savingMcp ? "导入中…" : "确认导入"}
                      </Button>
                    </div>
                  </div>
                ) : !editingMcpId && mcpAddMode === "local" ? (
                  <form onSubmit={e => void handleDetectMcp(e)} className="space-y-3">
                    <p className="text-[11.5px] text-[var(--muted-foreground)]">
                      仅用于本地自行开发、需要命令拉起的 MCP 源码目录（如 Python/uv 或 Node 项目）。识别后将自动填入「按协议登记」表单供你确认和调整。
                    </p>
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="min-w-48 flex-1 space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                        <span>本地 Linux 项目路径</span>
                        <Input
                          required
                          disabled={mcpFormBusy}
                          value={projectPath}
                          onChange={e => setProjectPath(e.target.value)}
                          placeholder="/home/user/projects/agentic-pwndbg"
                        />
                      </label>
                      <label className="w-24 space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                        <span>端口（可选）</span>
                        <Input
                          type="number"
                          min={1}
                          max={65535}
                          disabled={mcpFormBusy}
                          value={projectPort}
                          onChange={e => setProjectPort(e.target.value)}
                        />
                      </label>
                      <Button type="submit" variant="default" size="sm" disabled={mcpFormBusy || !projectPath.trim()}>
                        {detectingMcp ? "识别中…" : "识别并填入表单"}
                      </Button>
                    </div>
                    {detectionNotes.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--muted-foreground)]">
                        {detectionNotes.map((note, index) => (
                          <li key={index}>{note}</li>
                        ))}
                      </ul>
                    )}
                    <div className="flex justify-end">
                      <Button variant="outline" size="sm" onClick={closeMcpForm}>
                        取消
                      </Button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={e => void handleSaveMcp(e)}>
                    <fieldset disabled={mcpFormBusy} className="min-w-0 space-y-3">
                      {detectionNotes.length > 0 && (
                        <ul className="list-disc space-y-0.5 rounded-lg border border-[var(--accent)]/25 bg-[var(--accent)]/5 py-2 pl-6 pr-3 text-[11.5px] text-[var(--muted-foreground)]">
                          {detectionNotes.map((note, index) => (
                            <li key={index}>{note}</li>
                          ))}
                        </ul>
                      )}
                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                          <span>服务名称（唯一标识）</span>
                          <Input required value={sName} onChange={e => setSName(e.target.value)} placeholder="例如 ida-pro / github / pwndbg" />
                        </label>
                        <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                          <span>传输协议</span>
                          <select
                            value={sTransport}
                            onChange={e => setSTransport(e.target.value as McpTransportType)}
                            className="h-8 w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] px-2 text-[12px] text-[var(--foreground)] outline-none"
                          >
                            <option value="stdio">stdio（标准输入输出命令，如 npx / uvx / python）</option>
                            <option value="http">HTTP / Streamable HTTP（URL 接入）</option>
                            <option value="sse">SSE（Server-Sent Events URL，Claude Code 原生支持）</option>
                          </select>
                        </label>
                      </div>

                      <label className="block space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                        <span>用途说明</span>
                        <Input value={sDesc} onChange={e => setSDesc(e.target.value)} placeholder="可选说明" />
                      </label>

                      {sTransport === "stdio" ? (
                        <>
                          <div className="grid grid-cols-2 gap-3">
                            <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                              <span>启动命令</span>
                              <Input required value={sCommand} onChange={e => setSCommand(e.target.value)} placeholder="npx / uvx / node / python3 / 可执行路径" />
                            </label>
                            <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                              <span>启动参数（空格分隔，支持引号）</span>
                              <Input value={sArgs} onChange={e => setSArgs(e.target.value)} placeholder="-y @modelcontextprotocol/server-..." />
                            </label>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                              <span>环境变量（可选，每行 KEY=VALUE）</span>
                              <textarea
                                rows={2}
                                value={sEnvText}
                                onChange={e => setSEnvText(e.target.value)}
                                placeholder="NODE_ENV=production"
                                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] p-2 font-mono-code text-[11.5px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]/60 outline-none focus:border-[var(--accent)]"
                              />
                            </label>
                            <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                              <span>加密凭证环境变量（可选，每行 KEY=SECRET）</span>
                              <textarea
                                rows={2}
                                value={sSecretEnvText}
                                onChange={e => setSSecretEnvText(e.target.value)}
                                placeholder={editingMcpId ? "留空则保留已有加密凭证" : "GITHUB_TOKEN=ghp_..."}
                                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--input-bg)] p-2 font-mono-code text-[11.5px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)]/60 outline-none focus:border-[var(--accent)]"
                              />
                            </label>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="grid grid-cols-2 gap-3">
                            <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                              <span>服务地址 ({sTransport === "sse" ? "SSE Endpoint" : "Streamable HTTP URL"})</span>
                              <Input
                                required
                                value={sUrl}
                                onChange={e => setSUrl(e.target.value)}
                                placeholder={sTransport === "sse" ? "http://127.0.0.1:13337/sse" : "http://127.0.0.1:8765/mcp"}
                              />
                            </label>
                            <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                              <span>Bearer Token 鉴权（可选，本机加密存储）</span>
                              <Input
                                type="password"
                                value={sBearerToken}
                                onChange={e => setSBearerToken(e.target.value)}
                                placeholder={editingMcpId ? "留空则保持不变" : "如无需鉴权请留空"}
                              />
                            </label>
                          </div>
                          <div className="space-y-3 rounded-lg border border-[var(--border)] p-3">
                            <label className="flex items-center gap-2 text-[12px] font-medium text-[var(--foreground)]">
                              <input type="checkbox" checked={sServiceEnabled} onChange={e => setSServiceEnabled(e.target.checked)} />
                              需要工作台一键启停本地进程（外部/远端服务无需勾选）
                            </label>
                            {sServiceEnabled && (
                              <>
                                <div className="grid grid-cols-2 gap-3">
                                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                                    <span>启动命令</span>
                                    <Input required value={sServiceCmd} onChange={e => setSServiceCmd(e.target.value)} placeholder=".venv/bin/agentic-pwndbg 或 uv" />
                                  </label>
                                  <label className="space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                                    <span>工作目录</span>
                                    <Input value={sServiceCwd} onChange={e => setSServiceCwd(e.target.value)} placeholder="/home/user/projects/agentic-pwndbg" />
                                  </label>
                                </div>
                                <label className="block space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                                  <span>启动参数（空格分隔，支持引号）</span>
                                  <Input value={sServiceArgs} onChange={e => setSServiceArgs(e.target.value)} placeholder="--transport streamable-http --host 127.0.0.1 --port 8765 --path /mcp" />
                                </label>
                                <label className="block space-y-1 text-[11.5px] text-[var(--muted-foreground)]">
                                  <span>健康检查 URL（留空时使用服务地址）</span>
                                  <Input value={sServiceHealthUrl} onChange={e => setSServiceHealthUrl(e.target.value)} placeholder="http://127.0.0.1:8765/mcp" />
                                </label>
                                <label className="flex items-center gap-2 text-[11.5px] text-[var(--muted-foreground)]">
                                  <input type="checkbox" checked={sServiceAutoStart} onChange={e => setSServiceAutoStart(e.target.checked)} />
                                  启用该 MCP 时自动启动服务
                                </label>
                              </>
                            )}
                          </div>
                        </>
                      )}

                      <div className="flex justify-end gap-2 pt-1">
                        <Button variant="outline" size="sm" onClick={closeMcpForm}>
                          取消
                        </Button>
                        <Button type="submit" variant="default" size="sm">
                          {savingMcp ? "保存中…" : editingMcpId ? "保存修改" : "登记到资源库"}
                        </Button>
                      </div>
                    </fieldset>
                  </form>
                )}
              </div>
            )}

            <div className="space-y-2">
              {data.mcpServers.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] py-10 text-center text-[12px] text-[var(--muted-foreground)]">
                  资源库为空
                </div>
              ) : (
                data.mcpServers.map(srv => {
                  const runtime = data.mcpServices.find(r => r.mcpServerId === srv.id);
                  const status = runtime?.status ?? "stopped";
                  const badge = mcpServiceBadges[status];
                  const canStop = status === "running" || status === "starting";
                  const hasService = Boolean(srv.serviceConfig?.command);
                  const showLogs = expandedLogIds.has(srv.id);
                  const starting = pendingServiceActions.has(srv.id + ":start");
                  const stopping = pendingServiceActions.has(srv.id + ":stop");
                  const restarting = pendingServiceActions.has(srv.id + ":restart");
                  return (
                    <div
                      key={srv.id}
                      className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-code text-[12.5px] font-semibold text-[var(--foreground)]">
                              {srv.name}
                            </span>
                            <Badge tone="neutral">{srv.transport}</Badge>
                            {(hasService || canStop) && (
                              <Badge tone={badge.tone}>
                                {badge.label}{status === "running" && runtime?.pid != null ? ` PID ${runtime.pid}` : ""}
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
                            {srv.transport === "stdio"
                              ? [srv.command, formatMcpArgs(srv.args)].filter(Boolean).join(" ")
                              : srv.url}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button variant="ghost-muted" size="xs" disabled={mcpFormBusy} onClick={() => openMcpForm(srv)}>
                            <Pencil className="h-3.5 w-3.5" />
                            编辑
                          </Button>
                          <Button variant="ghost-muted" size="xs" disabled={mcpFormBusy} onClick={() => void handleDeleteMcp(srv.id, srv.name)}>
                            <Trash2 className="h-3.5 w-3.5 hover:text-rose-400" />
                            删除
                          </Button>
                        </div>
                      </div>
                      {(hasService || canStop) && (
                        <>
                          {runtime?.lastError && <p className="break-words text-[11.5px] text-rose-500 dark:text-rose-400">{runtime.lastError}</p>}
                          <div className="flex flex-wrap items-center gap-1.5">
                            {canStop ? (
                              <Button variant="outline" size="xs" disabled={stopping} onClick={() => void handleMcpServiceAction(srv.id, "stop")}>
                                <Square className="h-3 w-3" />
                                停止
                              </Button>
                            ) : (
                              <Button variant="outline" size="xs" disabled={starting || stopping || restarting} onClick={() => void handleMcpServiceAction(srv.id, "start")}>
                                <Play className="h-3 w-3" />
                                启动
                              </Button>
                            )}
                            {hasService && status === "running" && (
                              <Button variant="outline" size="xs" disabled={starting || stopping || restarting} onClick={() => void handleMcpServiceAction(srv.id, "restart")}>
                                <RotateCw className="h-3 w-3" />
                                重启
                              </Button>
                            )}
                            <Button variant="ghost-muted" size="xs" aria-expanded={showLogs} onClick={() => toggleMcpLogs(srv.id)}>
                              <Terminal className="h-3 w-3" />
                              日志
                            </Button>
                          </div>
                          {showLogs && (
                            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-2 font-mono-code text-[11px] text-[var(--muted-foreground)]">
                              {runtime?.recentLogs.length ? runtime.recentLogs.join("\n") : "暂无日志"}
                            </pre>
                          )}
                        </>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {tab === "appearance" && (
          <>
            <AppearanceSettingsPanel
              appearance={appearance}
              onChange={updateAppearance}
              notificationMode={notificationMode}
              onNotificationModeChange={updateNotificationMode}
            />
            <label className="mt-4 flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-[var(--border)] p-3">
              <span>
                <span className="block text-[12px] font-medium">重启后恢复未发送的草稿</span>
                <span className="text-[11px] text-[var(--muted-foreground)]">开启后，草稿原文保存在本机。关闭时清除已保存的草稿。</span>
              </span>
              <input type="checkbox" checked={persistDrafts} onChange={e => updateDraftPersistence(e.target.checked)} />
            </label>
          </>
        )}

        {tab === "environment" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--foreground)]">WSL2 与本地运行时</h3>
                <p className="mt-0.5 text-[12px] text-[var(--muted-foreground)]">
                  默认仅探测本机组件，绝不在后台静默联网；仅在你手动点击「检查更新」或「一键更新/安装」时访问官方源。
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={checkingAgentUpdates}
                  onClick={() => void handleCheckAgentUpdates(true)}
                  title="手动按需查询 npm registry 对比 Claude Code 与 Codex 最新版本"
                >
                  {checkingAgentUpdates ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ArrowUpCircle className="h-3.5 w-3.5" />
                  )}
                  <span>{checkingAgentUpdates ? "检查中…" : "检查 Agent 更新"}</span>
                </Button>
                <Button variant="outline" size="sm" onClick={() => void refresh()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>重新探测</span>
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-1.5 text-[12px]">
                <div className="text-[11px] text-[var(--muted-foreground)]">运行环境</div>
                <div className="font-semibold text-[var(--foreground)]">
                  {data.environment.isWsl
                    ? `WSL2 · ${data.environment.wslDistroName || "Linux"}`
                    : `${data.environment.platform} (${data.environment.arch})`}
                </div>
                <div className="font-mono-code text-[11px] text-[var(--muted-foreground)]">
                  Node {data.environment.nodeVersion}
                </div>
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-1.5 text-[12px]">
                <div className="text-[11px] text-[var(--muted-foreground)]">工作台联网边界</div>
                <div className="flex items-center gap-1.5 font-semibold text-emerald-400">
                  <ShieldCheck className="h-4 w-4" />
                  <span>零后台遥测 · 更新手动触发</span>
                </div>
                <div className="truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
                  数据目录：{data.environment.hoaHome}
                </div>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[12px] font-semibold text-[var(--foreground)]">Agent CLI 版本与维护</div>
                <span className="text-[11px] text-[var(--muted-foreground)]">
                  更新前自动校验是否存在运行中的对应会话
                </span>
              </div>
              <div className="space-y-2.5">
                {data.environment.agents.map(a => {
                  const maint = a.maintenance;
                  const isRunningMaint =
                    busyAgentAction === a.agentType ||
                    maint?.phase === "updating" ||
                    maint?.phase === "installing" ||
                    maint?.phase === "checking";
                  const showLogs = expandedAgentLogIds.has(a.agentType);
                  const methodLabel = a.installMethod
                    ? agentInstallMethodLabels[a.installMethod] ?? a.installMethod
                    : a.installed
                      ? "已检测"
                      : "未安装";
                  const cmdToDisplay = a.installed ? a.updateCommand : a.installCommand;
                  return (
                    <div
                      key={a.agentType}
                      className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--canvas)] p-3 text-[12px]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[var(--foreground)]">{agentName(a.agentType)}</span>
                            <Badge tone={a.installed ? "success" : "danger"}>
                              {a.installed ? a.version || "已安装" : "未安装"}
                            </Badge>
                            <Badge tone="neutral">{methodLabel}</Badge>
                            {a.updateAvailable && a.latestVersion && (
                              <Badge tone="accent">可更新至 v{a.latestVersion.replace(/^v/, "")}</Badge>
                            )}
                            {a.installed && !a.updateAvailable && a.latestVersion && (
                              <Badge tone="success">已是最新 (v{a.latestVersion.replace(/^v/, "")})</Badge>
                            )}
                          </div>
                          {a.binaryPath && (
                            <div className="truncate font-mono-code text-[11px] text-[var(--muted-foreground)]">
                              {a.binaryPath}
                              {a.realBinaryPath && a.realBinaryPath !== a.binaryPath ? ` → ${a.realBinaryPath}` : ""}
                            </div>
                          )}
                          {a.error && (
                            <div className="text-[11px] text-amber-400">{a.error}</div>
                          )}
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          {a.installed && a.canUpdate && (
                            <Button
                              variant={a.updateAvailable ? "default" : "outline"}
                              size="xs"
                              disabled={isRunningMaint}
                              onClick={() => void handleUpdateAgentCli(a.agentType, a.updateCommand)}
                            >
                              {isRunningMaint ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <ArrowUpCircle className="h-3 w-3" />
                              )}
                              <span>{a.updateAvailable ? "一键更新" : "重新更新"}</span>
                            </Button>
                          )}
                          {!a.installed && a.installCommand && (
                            <Button
                              variant="default"
                              size="xs"
                              disabled={isRunningMaint}
                              onClick={() => void handleInstallAgentCli(a.agentType, a.installCommand)}
                            >
                              {isRunningMaint ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Download className="h-3 w-3" />
                              )}
                              <span>一键安装</span>
                            </Button>
                          )}
                          {cmdToDisplay && (
                            <Button
                              variant="ghost-muted"
                              size="xs"
                              onClick={() => void navigator.clipboard.writeText(cmdToDisplay).catch(() => undefined)}
                              title={`复制命令：${cmdToDisplay}`}
                            >
                              <Copy className="h-3 w-3" />
                              <span>复制命令</span>
                            </Button>
                          )}
                          {maint && maint.recentLogs.length > 0 && (
                            <Button
                              variant="ghost-muted"
                              size="xs"
                              onClick={() =>
                                setExpandedAgentLogIds(prev => {
                                  const next = new Set(prev);
                                  if (next.has(a.agentType)) next.delete(a.agentType);
                                  else next.add(a.agentType);
                                  return next;
                                })
                              }
                            >
                              <Terminal className="h-3 w-3" />
                              <span>{showLogs ? "隐藏日志" : "日志"}</span>
                            </Button>
                          )}
                        </div>
                      </div>

                      {cmdToDisplay && (
                        <div className="truncate rounded-md border border-[var(--border)]/70 bg-[var(--surface)] px-2.5 py-1 font-mono-code text-[11px] text-[var(--muted-foreground)]">
                          $ {cmdToDisplay}
                        </div>
                      )}

                      {maint && (maint.phase === "updating" || maint.phase === "installing") && (
                        <div className="flex items-center gap-2 rounded-md border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2.5 py-1.5 text-[11px] text-[var(--foreground)]">
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                          <span className="truncate font-mono-code">
                            {maint.progressLine || "正在执行升级命令，请稍候…"}
                          </span>
                        </div>
                      )}

                      {maint?.phase === "succeeded" && maint.action && maint.action !== "check" && (
                        <div className="flex items-center gap-1.5 text-[11px] text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {maint.action === "install" ? "安装完成" : "更新完成"}，已自动重新探测本地版本。
                          </span>
                        </div>
                      )}

                      {maint?.phase === "failed" && maint.error && (
                        <div className="flex items-start gap-1.5 text-[11px] text-rose-400">
                          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span className="break-words">{maint.error}</span>
                        </div>
                      )}

                      {showLogs && maint && maint.recentLogs.length > 0 && (
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 font-mono-code text-[10.5px] text-[var(--muted-foreground)]">
                          {maint.recentLogs.join("\n")}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {wslState && (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[var(--foreground)]">Windows WSL2 发行版切换</span>
                  <Badge tone={wslState.available ? "success" : "danger"}>
                    {wslState.available ? "WSL 可用" : "WSL 不可用"}
                  </Badge>
                </div>
                <div className="space-y-1.5">
                  {wslState.distros.map(d => (
                    <div
                      key={d.name}
                      className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 text-[12px]"
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--foreground)]">{d.name}</span>
                        <Badge tone={d.version === 2 ? "accent" : "warning"}>WSL {d.version}</Badge>
                        {d.isDefault && <Badge tone="neutral">默认</Badge>}
                      </div>
                      <Button
                        variant={wslState.distro === d.name ? "secondary" : "outline"}
                        size="xs"
                        disabled={busyWsl || d.version !== 2 || wslState.distro === d.name}
                        onClick={() => void handleSwitchDistro(d.name)}
                      >
                        {wslState.distro === d.name ? "当前连接" : "切换连接"}
                      </Button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
