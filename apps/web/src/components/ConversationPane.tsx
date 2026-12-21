import {
  AlertTriangle,
  ArrowUp,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Cpu,
  FolderOpen,
  FolderPlus,
  History,
  Network,
  Plus,
  Quote,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Split,
  Square,
  TerminalSquare,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  checkAgentProtocolCompatibility,
  SUPPORTED_REASONING_EFFORTS,
  type AgentType,
  type ApprovalMode,
  type ApprovalRequest,
  type McpVerificationReport,
  type PendingSessionConfig,
  type ReasoningEffort,
  type SessionMcpOverride,
  type SessionMessage,
} from "@hoa/contracts";
import { api } from "../api/client";
import { cn } from "../lib/cn";
import {
  applyComposerCompletion,
  detectComposerTrigger,
  filterSlashItems,
  parseSubmittedSlashCommand,
  type ComposerCommandItem,
  type ComposerTrigger,
} from "../lib/composerCommands";
import { agentName, approvalModeLabel, protocolLabel, reasoningLabel, useWorkbench } from "../state";
import { ComposerCommandMenu } from "./ComposerCommandMenu";
import { TimelineMinimap } from "./TimelineMinimap";
import { ToolWorkLog } from "./ToolWorkLog";
import {
  Badge,
  Button,
  CopyButton,
  HoaBrandMark,
  MarkdownContent,
  ModalShell,
  Switch,
} from "./ui/primitives";

function InlineApprovalCard({
  approval,
  onResolved,
}: {
  approval: ApprovalRequest;
  onResolved: () => Promise<void>;
}) {
  const { report } = useWorkbench();
  const [busy, setBusy] = useState(false);

  const act = async (decision: "allow" | "deny" | "cancel") => {
    setBusy(true);
    try {
      await api.resolve(approval.id, { decision });
      await onResolved();
    } catch (err) {
      report(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <ShieldAlert className="h-4 w-4 text-amber-400" />
          <span className="text-[12.5px] font-semibold text-amber-200">等待人工确认</span>
          <Badge tone="warning">{approval.workspaceName}</Badge>
          <Badge tone="neutral">{approval.sessionTitle}</Badge>
        </div>
        <span className="font-mono-code text-[11px] text-[var(--muted-foreground)]">{approval.toolName}</span>
      </div>

      <pre className="mt-2.5 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-3 py-2 font-mono-code text-[11.5px] text-[var(--foreground)]">
        {approval.summary}
      </pre>

      <div className="mt-3 flex items-center justify-end gap-2">
        {approval.availableDecisions.includes("cancel") && (
          <Button variant="ghost-muted" size="xs" disabled={busy} onClick={() => void act("cancel")}>
            取消本轮
          </Button>
        )}
        <Button variant="outline" size="xs" disabled={busy} onClick={() => void act("deny")}>
          拒绝
        </Button>
        <Button variant="default" size="xs" disabled={busy} onClick={() => void act("allow")}>
          允许执行
        </Button>
      </div>
    </div>
  );
}

export function ConversationPane() {
  const {
    data,
    workspace,
    session,
    detail,
    policies,
    skills,
    drafts,
    settings,
    select,
    openRightPanel,
    openSideChat,
    openContextMenu,
    registerComposerInserter,
    createWorkspace,
    createSession,
    refresh,
    reloadDetails,
    setOverrides,
    report,
  } = useWorkbench();

  const [draft, setDraft] = useState("");
  const [cursorPos, setCursorPos] = useState(0);
  const [sending, setSending] = useState(false);
  const [openMenu, setOpenMenu] = useState<"agent" | "model" | "effort" | "approval" | "mcp" | null>(null);
  const [providerConfirm, setProviderConfirm] = useState<{
    input: {
      agentType?: AgentType;
      modelConnectionId?: string | null;
      reasoningEffort?: ReasoningEffort;
      approvalMode?: ApprovalMode;
    };
    message: string;
    pending?: PendingSessionConfig;
  } | null>(null);
  const [unauthorizedAlert, setUnauthorizedAlert] = useState<McpVerificationReport | null>(null);

  // Slash & @mention command palette state
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  const [commandActiveIndex, setCommandActiveIndex] = useState(0);
  const [mentionFiles, setMentionFiles] = useState<string[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);

  // Quick conversation search & jump highlight
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCursor, setSearchCursor] = useState(0);
  const [flashedMsgId, setFlashedMsgId] = useState<string | null>(null);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const messageElementsRef = useRef(new Map<string, HTMLElement>());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const menuHostRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const messages = detail?.session.id === session?.id ? detail?.messages ?? [] : [];

  // Sync draft per session
  useEffect(() => {
    const nextDraft = session ? drafts.get(session.id) ?? "" : "";
    setDraft(nextDraft);
    setCursorPos(nextDraft.length);
    setUnauthorizedAlert(null);
    setOpenMenu(null);
    setCommandMenuDismissed(false);
    setSearchOpen(false);
    setSearchQuery("");
    stickToBottomRef.current = true;
  }, [session?.id, drafts]);

  // Register composer snippet inserter (used by right-click menus across workbench)
  useEffect(() => {
    registerComposerInserter(snippet => {
      const el = textareaRef.current;
      setDraft(prev => {
        const start = el ? el.selectionStart : prev.length;
        const end = el ? el.selectionEnd : prev.length;
        const next = `${prev.slice(0, start)}${snippet}${prev.slice(end)}`;
        if (session) drafts.set(session.id, next);
        const nextPos = start + snippet.length;
        setCursorPos(nextPos);
        requestAnimationFrame(() => {
          el?.focus();
          el?.setSelectionRange(nextPos, nextPos);
        });
        return next;
      });
    });
    return () => registerComposerInserter(null);
  }, [registerComposerInserter, session, drafts]);

  // Ctrl/Cmd+F opens in-conversation quick search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f" && session) {
        e.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session]);

  // Close toolbar popovers on outside click
  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (menuHostRef.current && !menuHostRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openMenu]);

  // Auto-scroll message stream only when user is near bottom
  useEffect(() => {
    const el = scrollerRef.current;
    if (el && stickToBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, messages.at(-1)?.content.length, detail?.approvals.length]);

  // Auto-grow textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [draft]);

  // Detect active `/` or `@` composer trigger
  const trigger: ComposerTrigger | null = useMemo(
    () => detectComposerTrigger(draft, cursorPos),
    [draft, cursorPos],
  );

  // Fetch matching workspace files when `@` trigger is active
  useEffect(() => {
    if (!workspace || trigger?.kind !== "mention") {
      setMentionFiles([]);
      setLoadingFiles(false);
      return;
    }
    let cancelled = false;
    setLoadingFiles(true);
    const timer = window.setTimeout(() => {
      void api
        .searchFiles(workspace.id, trigger.query)
        .then(res => {
          if (!cancelled) setMentionFiles(res.files);
        })
        .catch(() => {
          if (!cancelled) setMentionFiles([]);
        })
        .finally(() => {
          if (!cancelled) setLoadingFiles(false);
        });
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [workspace?.id, trigger?.kind, trigger?.query]);

  const commandItems: ComposerCommandItem[] = useMemo(() => {
    if (!trigger) return [];
    if (trigger.kind === "slash") return filterSlashItems(trigger.query, skills);
    return mentionFiles.map(filePath => {
      const idx = filePath.lastIndexOf("/");
      return {
        id: `file:${filePath}`,
        type: "file" as const,
        path: filePath,
        label: idx >= 0 ? filePath.slice(idx + 1) : filePath,
        description: idx >= 0 ? filePath.slice(0, idx) : "工作区根目录",
      };
    });
  }, [trigger, skills, mentionFiles]);

  const commandMenuOpen = Boolean(trigger && !commandMenuDismissed);

  useEffect(() => {
    setCommandActiveIndex(0);
  }, [trigger?.kind, trigger?.query, commandItems.length]);

  // Conversation search matches
  const matchedMessageIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return messages
      .filter(m => m.content.toLowerCase().includes(q) || m.toolCalls.some(tc => tc.name.toLowerCase().includes(q)))
      .map(m => m.id);
  }, [messages, searchQuery]);

  const matchedSet = useMemo(() => new Set(matchedMessageIds), [matchedMessageIds]);

  const jumpToMessage = useCallback((messageId: string) => {
    const el = messageElementsRef.current.get(messageId);
    if (!el) return;
    stickToBottomRef.current = false;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setFlashedMsgId(messageId);
    window.setTimeout(() => {
      setFlashedMsgId(curr => (curr === messageId ? null : curr));
    }, 1100);
  }, []);

  const stepSearch = (delta: number) => {
    if (matchedMessageIds.length === 0) return;
    const next = (searchCursor + delta + matchedMessageIds.length) % matchedMessageIds.length;
    setSearchCursor(next);
    const id = matchedMessageIds[next];
    if (id) jumpToMessage(id);
  };

  const effectiveMcpIds = useMemo(() => {
    const allowedDefaults = new Set(
      (policies ?? []).filter(p => p.allowed && p.enabledByDefault).map(p => p.mcpServerId),
    );
    for (const o of detail?.mcpOverrides ?? []) {
      if (o.enabled) allowedDefaults.add(o.mcpServerId);
      else allowedDefaults.delete(o.mcpServerId);
    }
    return allowedDefaults;
  }, [policies, detail?.mcpOverrides]);

  const activeModel = useMemo(
    () => data.modelConnections.find(m => m.id === session?.modelConnectionId),
    [data.modelConnections, session?.modelConnectionId],
  );

  const pendingApprovals = useMemo(
    () => data.pendingApprovals.filter(a => session && a.sessionId === session.id),
    [data.pendingApprovals, session],
  );

  const activeReport =
    unauthorizedAlert ?? (detail?.mcpReport?.verificationStatus === "unauthorized_detected" ? detail.mcpReport : null);

  const handleDraftChange = (val: string, nextCursor?: number) => {
    setDraft(val);
    setCursorPos(nextCursor ?? val.length);
    setCommandMenuDismissed(false);
    if (session) drafts.set(session.id, val);
  };

  const clearDraft = () => {
    setDraft("");
    setCursorPos(0);
    if (session) drafts.delete(session.id);
  };

  const handleSwitchConfig = async (
    patch: {
      agentType?: AgentType;
      modelConnectionId?: string | null;
      reasoningEffort?: ReasoningEffort;
      approvalMode?: ApprovalMode;
    },
    confirmProviderChange = false,
  ) => {
    if (!session) return;
    setOpenMenu(null);
    try {
      const res = await api.switchModel(session.id, { ...patch, confirmProviderChange });
      if ("conflict" in res) {
        setProviderConfirm({
          input: patch,
          message: res.message,
          pending: res.details.pendingConfig as PendingSessionConfig | undefined,
        });
        return;
      }
      setProviderConfirm(null);
      await refresh();
      reloadDetails();
    } catch (err) {
      report(err);
    }
  };

  const handleToggleSessionMcp = async (serverId: string, nextEnabled: boolean, needsExplicitAuth: boolean) => {
    if (!session) return;
    const current = detail?.mcpOverrides ?? [];
    const next: SessionMcpOverride[] = [
      ...current.filter(o => o.mcpServerId !== serverId),
      { mcpServerId: serverId, enabled: nextEnabled, explicitlyAuthorized: nextEnabled && needsExplicitAuth },
    ];
    try {
      const saved = await api.setOverrides(session.id, { overrides: next });
      setOverrides(session.id, saved);
      reloadDetails();
    } catch (err) {
      report(err);
    }
  };

  const isBusy = Boolean(session && (session.status === "running" || session.status === "waiting_approval"));

  const executeBuiltinSlash = async (
    command: ReturnType<typeof parseSubmittedSlashCommand> & { kind: "builtin" },
  ): Promise<boolean> => {
    if (!session || !workspace) return false;
    switch (command.command) {
      case "btw":
      case "side": {
        const ok = await openSideChat(command.args || undefined, session.id);
        if (ok) clearDraft();
        return ok;
      }
      case "fork": {
        const res = await api.forkSession(session.id, {
          isSideChat: false,
          ...(command.args ? { title: command.args } : {}),
        });
        if ("conflict" in res) {
          report(res.message);
          return false;
        }
        clearDraft();
        await refresh();
        select({ workspaceId: workspace.id, sessionId: res.session.id });
        return true;
      }
      case "clear": {
        if (isBusy) {
          report("当前会话正在运行，请先中止或等待完成后再执行 /clear");
          return false;
        }
        const sid = session.id;
        await api.clearSession(sid);
        clearDraft();
        await refresh();
        reloadDetails(sid);
        return true;
      }
      case "model":
        clearDraft();
        setOpenMenu("model");
        return true;
      case "agent":
        clearDraft();
        setOpenMenu("agent");
        return true;
      case "effort":
        clearDraft();
        setOpenMenu("effort");
        return true;
      case "mcp":
        clearDraft();
        openRightPanel("mcp");
        return true;
      case "terminal":
        clearDraft();
        openRightPanel("terminal");
        return true;
      case "new":
        clearDraft();
        await createSession(workspace);
        return true;
      case "find":
        clearDraft();
        setSearchOpen(true);
        if (command.args) setSearchQuery(command.args);
        requestAnimationFrame(() => searchInputRef.current?.focus());
        return true;
    }
  };

  const handleSend = async (allowUnauthorizedProjectMcp = false, overrideText?: string) => {
    if (!session) return;
    const text = (overrideText ?? draft).trim();
    if (!text || sending) return;

    // Intercept built-in slash commands (note: /btw, /side, /find, /terminal, /mcp work EVEN WHILE busy!)
    const parsed = parseSubmittedSlashCommand(text, skills);
    if (parsed?.kind === "builtin") {
      setSending(true);
      try {
        await executeBuiltinSlash(parsed);
      } catch (err) {
        report(err);
      } finally {
        setSending(false);
      }
      return;
    }

    if (isBusy) return;

    // Expand skill slash invocation into an explicit skill-guided prompt so both Claude Code & Codex respect it
    const payloadText =
      parsed?.kind === "skill"
        ? `请严格按照技能 \`${parsed.skill.name}\`（文件：\`${parsed.skill.filePath}\`）的说明执行任务。先读取该 SKILL.md 并遵循其步骤。\n\n${parsed.args || `执行 /${parsed.skill.slashName}`}`
        : text;

    const targetSessionId = session.id;
    setSending(true);
    stickToBottomRef.current = true;
    try {
      const res = await api.sendMessage(targetSessionId, {
        content: payloadText,
        ...(allowUnauthorizedProjectMcp ? { allowUnauthorizedProjectMcp: true } : {}),
      });
      if ("conflict" in res) {
        const rep = res.details.report as McpVerificationReport | undefined;
        if (rep) setUnauthorizedAlert(rep);
        return;
      }
      setUnauthorizedAlert(null);
      if (overrideText === undefined) clearDraft();
      reloadDetails(targetSessionId);
    } catch (err) {
      report(err);
    } finally {
      setSending(false);
    }
  };

  const handleSelectCommandItem = (item: ComposerCommandItem) => {
    if (!trigger) return;
    const result = applyComposerCompletion(draft, trigger, item);
    if (result.executeImmediately && item.type === "builtin") {
      void executeBuiltinSlash({ kind: "builtin", command: item.command, args: "" }).catch(report);
      return;
    }
    handleDraftChange(result.nextText, result.nextCursor);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(result.nextCursor, result.nextCursor);
    });
  };

  const handleCancel = async () => {
    if (!session) return;
    const targetSessionId = session.id;
    try {
      await api.cancel(targetSessionId);
      await refresh();
      reloadDetails(targetSessionId);
    } catch (err) {
      report(err);
    }
  };

  const openMessageContextMenu = (e: React.MouseEvent, msg: SessionMessage) => {
    const excerpt = msg.content.trim().slice(0, 120);
    openContextMenu(e, [
      {
        id: "copy-msg",
        label: "复制消息内容",
        icon: Copy,
        disabled: !msg.content,
        onSelect: () => {
          void navigator.clipboard.writeText(msg.content).catch(() => undefined);
        },
      },
      {
        id: "quote-msg",
        label: "引用到输入框",
        icon: Quote,
        disabled: !msg.content,
        onSelect: () => {
          const quoted = msg.content
            .split("\n")
            .slice(0, 6)
            .map(line => `> ${line}`)
            .join("\n");
          const el = textareaRef.current;
          const next = draft ? `${draft}\n\n${quoted}\n\n` : `${quoted}\n\n`;
          handleDraftChange(next, next.length);
          requestAnimationFrame(() => el?.focus());
        },
      },
      {
        id: "btw-msg",
        label: "就此消息发起 /btw 并发提问",
        icon: Split,
        disabled: !session,
        onSelect: () => {
          const seed = `/btw 关于「${excerpt}${msg.content.length > 120 ? "…" : ""}」：`;
          handleDraftChange(seed, seed.length);
          requestAnimationFrame(() => textareaRef.current?.focus());
        },
      },
      ...(msg.role === "user"
        ? [
            { type: "separator" as const, id: "sep-resend" },
            {
              id: "resend",
              label: "重新发送此提示词",
              icon: RotateCcw,
              disabled: isBusy || !activeModel,
              onSelect: () => handleSend(false, msg.content),
            },
          ]
        : []),
    ]);
  };

  // Can submit while busy when typing a concurrent/navigation slash command (`/btw`, `/side`, `/terminal`, `/mcp`, `/find`, `/new`, `/fork`)
  const parsedDraftCmd = useMemo(() => parseSubmittedSlashCommand(draft, skills), [draft, skills]);
  const canSubmitWhileBusy = Boolean(
    parsedDraftCmd?.kind === "builtin" && parsedDraftCmd.command !== "clear",
  );

  // Empty state: no workspace selected
  if (!workspace) {
    return (
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--canvas)] px-6">
        <div className="flex max-w-md flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--border-strong)] bg-[var(--surface)] shadow-sm">
            <HoaBrandMark className="h-7 w-7 text-[var(--foreground)]" />
          </div>
          <h1 className="mt-4 text-[18px] font-semibold tracking-tight text-[var(--foreground)]">
            The House of Agents
          </h1>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">
            选择一个普通 Linux 目录作为隔离工作区，按需装配与一键启动本地 MCP，并行推进多个 CTF 任务。
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button variant="default" onClick={() => createWorkspace()}>
              <FolderPlus className="h-3.5 w-3.5" />
              <span>新建工作区</span>
            </Button>
            <Button variant="secondary" onClick={() => settings("models")}>
              <Cpu className="h-3.5 w-3.5" />
              <span>配置模型连接</span>
            </Button>
            <Button variant="outline" onClick={() => settings("mcp")}>
              <Network className="h-3.5 w-3.5" />
              <span>MCP 资源库</span>
            </Button>
          </div>
        </div>
      </main>
    );
  }

  // Workspace selected, no session yet
  if (!session) {
    return (
      <main className="flex min-h-0 flex-1 flex-col items-center justify-center bg-[var(--canvas)] px-6">
        <div className="flex max-w-md flex-col items-center text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface)]">
            <FolderOpen className="h-5 w-5 text-[var(--muted-foreground)]" />
          </div>
          <h2 className="mt-3.5 text-[16px] font-semibold text-[var(--foreground)]">{workspace.name}</h2>
          <p className="mt-1 font-mono-code text-[11.5px] text-[var(--muted-foreground)]">{workspace.rootPath}</p>
          <Button variant="default" className="mt-5" onClick={() => void createSession(workspace)}>
            <Plus className="h-3.5 w-3.5" />
            <span>在此工作区新建会话</span>
          </Button>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-0 flex-1 flex-col bg-[var(--canvas)]">
      {/* Slim session header strip */}
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--canvas)] px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-[var(--foreground)]">{session.title}</span>
          {session.isSideChat && <Badge tone="accent">BTW 侧聊</Badge>}
          <span className="hidden truncate font-mono-code text-[11px] text-[var(--muted-foreground)] md:inline">
            {workspace.rootPath}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {session.runtime.pid && <Badge tone="success">PID {session.runtime.pid}</Badge>}
          {session.pendingConfig && <Badge tone="warning">下轮切换生效</Badge>}
          <Button
            variant="ghost-muted"
            size="icon-xs"
            onClick={() => {
              setSearchOpen(v => !v);
              requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
            title="对话快捷检索 (Ctrl+F)"
            className={cn(searchOpen && "bg-[var(--surface-raised)] text-[var(--foreground)]")}
          >
            <Search className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost-muted"
            size="xs"
            onClick={() => void openSideChat(undefined, session.id)}
            title="发起并发 /btw 侧边对话"
          >
            <Split className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">/btw</span>
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            onClick={() => openRightPanel("terminal")}
            title="打开右侧栏终端 (Ctrl+`)"
          >
            <TerminalSquare className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost-muted" size="xs" onClick={() => void createSession(workspace)} title="新建会话">
            <Plus className="h-3.5 w-3.5" />
            <span>新会话</span>
          </Button>
        </div>
      </div>

      {/* Inline quick-search bar (Ctrl+F / /find / minimap search button) */}
      {searchOpen && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)]/80 px-4 py-1.5">
          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={e => {
              setSearchQuery(e.target.value);
              setSearchCursor(0);
            }}
            onKeyDown={e => {
              if (e.key === "Escape") {
                setSearchOpen(false);
                setSearchQuery("");
              } else if (e.key === "Enter") {
                e.preventDefault();
                stepSearch(e.shiftKey ? -1 : 1);
              }
            }}
            placeholder="检索对话内容或工具名…（Enter 下一条，Shift+Enter 上一条，Esc 关闭）"
            className="min-w-0 flex-1 bg-transparent text-[12px] text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none"
          />
          <span className="shrink-0 font-mono-code text-[11px] text-[var(--muted-foreground)]">
            {searchQuery.trim()
              ? matchedMessageIds.length > 0
                ? `${Math.min(searchCursor + 1, matchedMessageIds.length)} / ${matchedMessageIds.length}`
                : "0 匹配"
              : `${messages.filter(m => m.role === "user").length} 轮`}
          </span>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            disabled={matchedMessageIds.length === 0}
            onClick={() => stepSearch(-1)}
            title="上一条匹配"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            disabled={matchedMessageIds.length === 0}
            onClick={() => stepSearch(1)}
            title="下一条匹配"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery("");
            }}
            title="关闭检索"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {/* Scrollable conversation timeline + T3-style vertical minimap quick navigator */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={scrollerRef}
          onScroll={e => {
            const el = e.currentTarget;
            stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
          className="h-full overflow-y-auto px-4 py-6 pr-10"
        >
          <div className="mx-auto flex max-w-[780px] flex-col gap-5">
            {session.interruptedOnRestart && (
              <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2.5 text-[12px] text-amber-200/90">
                <History className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <p className="font-medium">检测到上次退出时存在未完成轮次</p>
                  <p className="mt-0.5 text-[11.5px] text-amber-200/70">
                    已保留历史记录且不会自动重放中断前的工具调用；发送新消息将开启新的运行进程。
                  </p>
                </div>
              </div>
            )}

            {session.lastError && (
              <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/30 bg-rose-500/[0.07] px-3.5 py-2.5 text-[12px] text-rose-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <div className="min-w-0 flex-1 break-words">{session.lastError}</div>
              </div>
            )}

            {messages.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  <Bot className="h-5 w-5 text-[var(--muted-foreground)]" />
                </div>
                <p className="mt-3 text-[13.5px] font-medium text-[var(--foreground)]">
                  {agentName(session.agentType)} 已就绪
                </p>
                <p className="mt-1 max-w-md text-[12px] text-[var(--muted-foreground)]">
                  {activeModel
                    ? `当前连接：${activeModel.name} (${activeModel.modelId}) · 已启用 ${effectiveMcpIds.size} 个 MCP · 输入 / 查看指令与 ${skills.length} 个 Skill`
                    : "请先在下方选择一个兼容的模型连接，或前往设置添加自定义 API"}
                </p>
              </div>
            ) : (
              messages.map(msg => {
                const isHighlighted = flashedMsgId === msg.id || matchedSet.has(msg.id);
                const setNode = (node: HTMLDivElement | null) => {
                  if (node) messageElementsRef.current.set(msg.id, node);
                  else messageElementsRef.current.delete(msg.id);
                };

                if (msg.role === "system") {
                  return (
                    <div
                      key={msg.id}
                      ref={setNode}
                      className="flex items-center gap-3 py-1 text-[11px] text-[var(--muted-foreground)]"
                    >
                      <div className="h-px flex-1 bg-[var(--border)]" />
                      <span className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5">
                        {msg.content}
                      </span>
                      <div className="h-px flex-1 bg-[var(--border)]" />
                    </div>
                  );
                }

                if (msg.role === "user") {
                  return (
                    <div
                      key={msg.id}
                      ref={setNode}
                      onContextMenu={e => openMessageContextMenu(e, msg)}
                      className={cn(
                        "flex justify-end rounded-2xl transition-all duration-300",
                        isHighlighted && "ring-1 ring-[#51a2ff]/70 ring-offset-2 ring-offset-[var(--canvas)]",
                      )}
                    >
                      <div className="max-w-[82%] rounded-2xl border border-[var(--border)] bg-[var(--message-surface)] px-4 py-2.5 text-[13.5px] leading-relaxed whitespace-pre-wrap text-[var(--foreground)]">
                        {msg.content}
                      </div>
                    </div>
                  );
                }

                return (
                  <div
                    key={msg.id}
                    ref={setNode}
                    onContextMenu={e => openMessageContextMenu(e, msg)}
                    className={cn(
                      "group flex flex-col gap-1.5 rounded-xl p-1 -m-1 transition-all duration-300",
                      isHighlighted && "bg-[#51a2ff]/[0.06] ring-1 ring-[#51a2ff]/50",
                    )}
                  >
                    <div className="flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--foreground)]/85">{agentName(session.agentType)}</span>
                        {msg.modelId && <span className="font-mono-code opacity-75">{msg.modelId}</span>}
                        {msg.status === "streaming" && <Badge tone="accent">生成中…</Badge>}
                        {msg.status === "interrupted" && <Badge tone="warning">已中断</Badge>}
                        {msg.status === "error" && <Badge tone="danger">异常</Badge>}
                      </div>
                      {msg.content && (
                        <div className="flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                          <CopyButton text={msg.content} />
                        </div>
                      )}
                    </div>

                    {msg.toolCalls.length > 0 && (
                      <ToolWorkLog toolCalls={msg.toolCalls} streaming={msg.status === "streaming"} />
                    )}

                    {msg.content && <MarkdownContent content={msg.content} />}
                  </div>
                );
              })
            )}

            {pendingApprovals.map(a => (
              <InlineApprovalCard
                key={a.id}
                approval={a}
                onResolved={async () => {
                  await refresh();
                  reloadDetails();
                }}
              />
            ))}
          </div>
        </div>

        {/* Right-edge vertical timeline minimap (T3 Code quick-jump scrubber) */}
        <TimelineMinimap
          messages={messages}
          scrollContainerRef={scrollerRef}
          messageElementsRef={messageElementsRef}
          highlightedMessageIds={matchedSet}
          onJumpToMessage={jumpToMessage}
          onOpenSearch={() => {
            setSearchOpen(true);
            requestAnimationFrame(() => searchInputRef.current?.focus());
          }}
        />
      </div>

      {/* T3-style docked composer area */}
      <div className="shrink-0 px-4 pb-4 pt-2" ref={menuHostRef}>
        <div className="mx-auto max-w-[780px]">
          {/* Attached unauthorized MCP warning strip */}
          {activeReport && activeReport.unauthorizedServers.length > 0 && (
            <div className="mb-2 rounded-xl border border-rose-500/35 bg-rose-500/[0.08] px-3.5 py-2.5 text-[12px] text-rose-200">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium text-rose-300">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  <span>检测到未授权的自动发现 MCP，已暂停发送</span>
                </div>
                <Button
                  variant="destructive-outline"
                  size="xs"
                  onClick={() => void handleSend(true)}
                  disabled={!draft.trim() || sending}
                >
                  仅本次忽略并发送
                </Button>
              </div>
              <ul className="mt-1.5 space-y-0.5 font-mono-code text-[11px] text-rose-200/80">
                {activeReport.unauthorizedServers.map((u, idx) => (
                  <li key={`${u.name}-${idx}`}>
                    • {u.name}（来源：{u.source}）
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Main Composer Card with floating Slash/Skill/@File Command Menu */}
          <div className="composer-card relative rounded-2xl p-2.5">
            <ComposerCommandMenu
              open={commandMenuOpen}
              triggerKind={trigger?.kind ?? "slash"}
              items={commandItems}
              activeIndex={commandActiveIndex}
              loading={trigger?.kind === "mention" && loadingFiles}
              onActiveIndexChange={setCommandActiveIndex}
              onSelect={handleSelectCommandItem}
              onDismiss={() => setCommandMenuDismissed(true)}
            />

            <textarea
              ref={textareaRef}
              rows={2}
              value={draft}
              onChange={e => handleDraftChange(e.target.value, e.target.selectionStart)}
              onClick={e => setCursorPos(e.currentTarget.selectionStart)}
              onKeyUp={e => setCursorPos(e.currentTarget.selectionStart)}
              onKeyDown={e => {
                if (commandMenuOpen && !e.nativeEvent.isComposing) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setCommandActiveIndex(i => (commandItems.length ? (i + 1) % commandItems.length : 0));
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setCommandActiveIndex(i =>
                      commandItems.length ? (i - 1 + commandItems.length) % commandItems.length : 0,
                    );
                    return;
                  }
                  if ((e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) && commandItems[commandActiveIndex]) {
                    e.preventDefault();
                    handleSelectCommandItem(commandItems[commandActiveIndex]!);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setCommandMenuDismissed(true);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSend(false);
                }
              }}
              placeholder={
                isBusy
                  ? "主会话运行中… 可直接输入 /btw <问题> 并发提问，或输入 / 查看指令"
                  : activeModel
                    ? `向 ${agentName(session.agentType)} 发送指令…（输入 / 查看指令与 Skill，@ 引用文件，/btw 并发提问）`
                    : "请先选择或配置模型连接…"
              }
              className="max-h-[180px] min-h-[44px] w-full resize-none bg-transparent px-1.5 py-1 text-[13.5px] leading-relaxed text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none"
            />

            {/* Bottom pill toolbar */}
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)]/70 pt-2">
              <div className="flex flex-wrap items-center gap-1">
                {/* Agent pill */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu(openMenu === "agent" ? null : "agent")}
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-transparent px-2 text-[12px] font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    <Bot className="h-3.5 w-3.5" />
                    <span>{agentName(session.agentType)}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                  {openMenu === "agent" && (
                    <div className="dropdown-glass absolute bottom-9 left-0 z-30 w-48 rounded-xl p-1">
                      {(["claude-code", "codex"] as const).map(agent => (
                        <button
                          key={agent}
                          type="button"
                          onClick={() => void handleSwitchConfig({ agentType: agent })}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--foreground)] hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                        >
                          <span>{agentName(agent)}</span>
                          {session.agentType === agent && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Model selector pill */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu(openMenu === "model" ? null : "model")}
                    className={cn(
                      "inline-flex h-7 max-w-[240px] items-center gap-1.5 rounded-lg border border-transparent px-2 text-[12px] font-medium transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer",
                      activeModel ? "text-[var(--foreground)]" : "text-amber-300",
                    )}
                  >
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
                    <span className="truncate">{activeModel ? activeModel.name : "选择模型连接"}</span>
                    <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
                  </button>
                  {openMenu === "model" && (
                    <div className="dropdown-glass absolute bottom-9 left-0 z-30 w-80 rounded-xl p-1.5">
                      <div className="flex items-center justify-between px-2 py-1 text-[11px] text-[var(--muted-foreground)]">
                        <span>为当前会话切换模型（不影响其他工作区）</span>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            settings("models");
                          }}
                          className="text-[#51a2ff] hover:underline cursor-pointer"
                        >
                          管理
                        </button>
                      </div>
                      <div className="mt-1 max-h-60 space-y-0.5 overflow-y-auto">
                        {data.modelConnections.length === 0 ? (
                          <div className="px-2 py-4 text-center text-[12px] text-[var(--muted-foreground)]">
                            尚未配置任何模型连接
                          </div>
                        ) : (
                          data.modelConnections.map(m => {
                            const compat = checkAgentProtocolCompatibility(session.agentType, m.protocol);
                            const selected = session.modelConnectionId === m.id;
                            return (
                              <button
                                key={m.id}
                                type="button"
                                disabled={!compat.compatible}
                                onClick={() => void handleSwitchConfig({ modelConnectionId: m.id })}
                                className={cn(
                                  "flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                                  compat.compatible
                                    ? "hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                                    : "opacity-45 cursor-not-allowed",
                                )}
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--foreground)]">
                                    <span className="truncate">{m.name}</span>
                                    {m.capabilities.streaming && m.capabilities.toolCalling && (
                                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" title="已验证兼容" />
                                    )}
                                  </div>
                                  <div className="mt-0.5 truncate font-mono-code text-[10.5px] text-[var(--muted-foreground)]">
                                    {m.modelId} · {protocolLabel[m.protocol]}
                                  </div>
                                  {!compat.compatible && (
                                    <div className="mt-0.5 text-[10.5px] text-rose-400">
                                      与 {agentName(session.agentType)} 协议不兼容
                                    </div>
                                  )}
                                </div>
                                {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Reasoning Effort pill */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu(openMenu === "effort" ? null : "effort")}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-transparent px-2 text-[12px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer"
                  >
                    <span>推理：{reasoningLabel[session.reasoningEffort]}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                  {openMenu === "effort" && (
                    <div className="dropdown-glass absolute bottom-9 left-0 z-30 w-36 rounded-xl p-1">
                      {SUPPORTED_REASONING_EFFORTS[session.agentType].map(level => (
                        <button
                          key={level}
                          type="button"
                          onClick={() => void handleSwitchConfig({ reasoningEffort: level })}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] text-[var(--foreground)] hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                        >
                          <span>{reasoningLabel[level]}</span>
                          {session.reasoningEffort === level && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Permission / Approval mode pill (default: auto / skip permissions) */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu(openMenu === "approval" ? null : "approval")}
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-lg border border-transparent px-2 text-[12px] transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer",
                      session.approvalMode === "auto"
                        ? "text-emerald-400 hover:text-emerald-300"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                    )}
                    title="切换 Agent 权限审批模式（比赛推荐：跳过权限）"
                  >
                    {session.approvalMode === "auto" ? (
                      <ShieldOff className="h-3.5 w-3.5" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" />
                    )}
                    <span>{approvalModeLabel[session.approvalMode]}</span>
                    <ChevronDown className="h-3 w-3 opacity-60" />
                  </button>
                  {openMenu === "approval" && (
                    <div className="dropdown-glass absolute bottom-9 left-0 z-30 w-56 rounded-xl p-1">
                      {([
                        ["auto", "跳过权限", "全自动执行命令与工具（比赛默认）"],
                        ["auto-edits", "自动编辑", "自动放行文件修改，高危命令需确认"],
                        ["manual", "逐项审批", "每次工具调用均等待人工确认"],
                      ] as const).map(([mode, title, desc]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => void handleSwitchConfig({ approvalMode: mode })}
                          className="flex w-full items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left hover:bg-[var(--sidebar-row-hover)] cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-[12px] font-medium text-[var(--foreground)]">{title}</div>
                            <div className="text-[10.5px] text-[var(--muted-foreground)]">{desc}</div>
                          </div>
                          {session.approvalMode === mode && (
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Temporary Session MCP pill */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenMenu(openMenu === "mcp" ? null : "mcp")}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-lg border border-transparent px-2 text-[12px] transition-colors hover:bg-[var(--sidebar-row-hover)] cursor-pointer",
                      effectiveMcpIds.size > 0
                        ? "text-[var(--foreground)]"
                        : "text-[var(--muted-foreground)] hover:text-[var(--foreground)]",
                    )}
                  >
                    <Network className="h-3.5 w-3.5" />
                    <span>MCP {effectiveMcpIds.size}</span>
                  </button>
                  {openMenu === "mcp" && (
                    <div className="dropdown-glass absolute bottom-9 left-0 z-30 w-80 rounded-xl p-2">
                      <div className="mb-1.5 flex items-center justify-between px-1">
                        <span className="text-[11.5px] font-medium text-[var(--foreground)]">
                          本会话临时 MCP（不写回工作区默认）
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenu(null);
                            settings("mcp");
                          }}
                          className="text-[11px] text-[#51a2ff] hover:underline cursor-pointer"
                        >
                          资源库
                        </button>
                      </div>
                      <div className="max-h-64 space-y-1 overflow-y-auto">
                        {data.mcpServers.length === 0 ? (
                          <p className="py-4 text-center text-[11.5px] text-[var(--muted-foreground)]">
                            全局资源库暂无 MCP 服务
                          </p>
                        ) : (
                          data.mcpServers.map(srv => {
                            const policy = (policies ?? []).find(p => p.mcpServerId === srv.id);
                            const enabled = effectiveMcpIds.has(srv.id);
                            const outsideAllowlist = !policy?.allowed;
                            const svc = data.mcpServices.find(s => s.mcpServerId === srv.id);
                            return (
                              <div
                                key={srv.id}
                                className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--foreground)]">
                                    <span className="truncate font-mono-code">{srv.name}</span>
                                    {outsideAllowlist && <Badge tone="warning">临时授权</Badge>}
                                    {svc?.status === "running" && <Badge tone="success">运行中</Badge>}
                                  </div>
                                  {srv.description && (
                                    <p className="truncate text-[11px] text-[var(--muted-foreground)]">
                                      {srv.description}
                                    </p>
                                  )}
                                </div>
                                <Switch
                                  checked={enabled}
                                  onChange={checked => void handleToggleSessionMcp(srv.id, checked, outsideAllowlist)}
                                  label={`切换 ${srv.name}`}
                                />
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Quick "/" Slash Command hint button */}
                <button
                  type="button"
                  onClick={() => {
                    const next = draft.startsWith("/") ? draft : "/";
                    handleDraftChange(next, next.length);
                    requestAnimationFrame(() => {
                      textareaRef.current?.focus();
                      textareaRef.current?.setSelectionRange(next.length, next.length);
                    });
                  }}
                  title="打开斜杠指令与 Skill 列表"
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-transparent px-2 font-mono-code text-[11.5px] text-[var(--muted-foreground)] transition-colors hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)] cursor-pointer"
                >
                  <span>/</span>
                  <span className="hidden sm:inline font-sans">指令{skills.length > 0 ? ` · ${skills.length} Skill` : ""}</span>
                </button>
              </div>

              {/* Send / Concurrent-BTW / Stop action */}
              <div className="flex items-center gap-1.5">
                {isBusy && canSubmitWhileBusy && (
                  <Button
                    variant="default"
                    size="xs"
                    className="h-7 rounded-full px-2.5"
                    disabled={sending}
                    onClick={() => void handleSend(false)}
                    title="并发执行斜杠指令（不中断主会话）"
                  >
                    <Split className="h-3 w-3" />
                    <span>并发发送</span>
                  </Button>
                )}
                {isBusy ? (
                  <Button
                    variant="destructive"
                    size="icon"
                    className="h-7 w-7 rounded-full"
                    onClick={() => void handleCancel()}
                    title="中止当前执行"
                  >
                    <Square className="h-3 w-3 fill-current" />
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    size="icon"
                    className="h-7 w-7 rounded-full"
                    disabled={!draft.trim() || sending || (!activeModel && parsedDraftCmd?.kind !== "builtin")}
                    onClick={() => void handleSend(false)}
                    title="发送消息 (Enter)"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Provider-change confirmation dialog */}
      <ModalShell
        open={Boolean(providerConfirm)}
        onClose={() => setProviderConfirm(null)}
        title="确认更换 API 服务商"
        subtitle="当前会话已存在历史记录，更换服务商后新轮次可能将上下文发送至新目标地址"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setProviderConfirm(null)}>
              保留原配置
            </Button>
            <Button
              variant="default"
              size="sm"
              onClick={() => providerConfirm && void handleSwitchConfig(providerConfirm.input, true)}
            >
              确认更换
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] leading-relaxed text-[var(--foreground)]/90">{providerConfirm?.message}</p>
        {providerConfirm?.pending?.notice && (
          <p className="mt-2 text-[12px] text-[var(--muted-foreground)]">{providerConfirm.pending.notice}</p>
        )}
      </ModalShell>
    </main>
  );
}
