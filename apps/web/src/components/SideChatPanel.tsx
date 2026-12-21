import type { Session, SessionDetailResponse } from "@hoa/contracts";
import { ArrowUp, ArrowUpRight, LoaderCircle, Plus, Square, Trash2 } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { cn } from "../lib/cn";
import { LiveWorkingBar, ToolWorkLog } from "./ToolWorkLog";
import { Badge, Button, CopyButton, MarkdownContent, StatusDot } from "./ui/primitives";

export interface SideChatPanelProps {
  sideSessions: Session[];
  activeSideSessionId: string | null;
  detail: SessionDetailResponse | undefined;
  onSelectSideSession: (sessionId: string) => void;
  onCreateSideChat: (initialQuestion?: string) => Promise<void>;
  onSendSideMessage: (sessionId: string, content: string) => Promise<void>;
  onCancelSideSession: (sessionId: string) => Promise<void>;
  onPromoteToMain: (sessionId: string) => void;
  onDeleteSideSession: (sessionId: string) => Promise<void>;
}

type PendingAction = "send" | "cancel" | "delete";
type SessionInput = { draft: string; pending: ReadonlySet<PendingAction>; error: string | null };
const emptyInput: SessionInput = { draft: "", pending: new Set(), error: null };
const actionErrors: Record<PendingAction, string> = {
  send: "发送失败，请重试。",
  cancel: "停止生成失败，请重试。",
  delete: "删除侧聊失败，请重试。",
};

export function SideChatPanel({
  sideSessions, activeSideSessionId, detail, onSelectSideSession, onCreateSideChat,
  onSendSideMessage, onCancelSideSession, onPromoteToMain, onDeleteSideSession,
}: SideChatPanelProps) {
  const panelId = useId();
  const activeTabRef = useRef<HTMLButtonElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const messageListRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [sessionInputs, setSessionInputs] = useState(() => new Map<string, SessionInput>());
  const pendingActions = useRef(new Map<string, Set<PendingAction>>());
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const activeSession = sideSessions.find(session => session.id === activeSideSessionId);
  const sessionId = activeSession?.id;
  const activeDetail = detail?.session.id === sessionId ? detail : undefined;
  const messages = activeDetail?.messages;
  const sessionStatus = activeSession?.status ?? activeDetail?.session.status;
  const streaming = messages?.some(message => message.status === "streaming") ?? false;
  const busy = sessionStatus === "running" || sessionStatus === "waiting_approval" || streaming;
  const { draft, pending, error } = (sessionId ? sessionInputs.get(sessionId) : undefined) ?? emptyInput;

  useLayoutEffect(() => {
    stickToBottom.current = true;
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [sessionId]);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (scroller && stickToBottom.current) scroller.scrollTop = scroller.scrollHeight;
  }, [messages, sessionId, busy, pending]);

  useEffect(() => {
    const scroller = scrollRef.current;
    const list = messageListRef.current;
    if (!scroller || !list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(list);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  function updateInput(id: string, update: (current: SessionInput) => SessionInput) {
    setSessionInputs(inputs => new Map(inputs).set(id, update(inputs.get(id) ?? emptyInput)));
  }

  async function runSessionAction(id: string, action: PendingAction, callback: () => Promise<void>) {
    const actions = pendingActions.current.get(id) ?? new Set<PendingAction>();
    const blocked = action === "cancel" ? actions.has("cancel") || actions.has("delete") : actions.size > 0;
    if (blocked) return false;
    actions.add(action);
    pendingActions.current.set(id, actions);
    const started = new Set(actions);
    updateInput(id, input => ({ ...input, pending: started, error: null }));
    try {
      await callback();
      return true;
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : actionErrors[action];
      updateInput(id, input => ({ ...input, error: message }));
      return false;
    } finally {
      actions.delete(action);
      if (!actions.size) pendingActions.current.delete(id);
      const remaining = new Set(actions);
      updateInput(id, input => ({ ...input, pending: remaining }));
    }
  }

  async function createChat() {
    if (creating) return;
    setCreateError(null);
    setCreating(true);
    try {
      await onCreateSideChat();
    } catch (err) {
      setCreateError(err instanceof Error && err.message ? err.message : "创建侧聊失败，请重试。");
    } finally {
      setCreating(false);
    }
  }

  async function sendMessage() {
    const content = draft.trim();
    if (!sessionId || !content || busy || pending.size) return;
    stickToBottom.current = true;
    const sent = await runSessionAction(sessionId, "send", () => onSendSideMessage(sessionId, content));
    if (sent) updateInput(sessionId, input => input.draft === draft ? { ...input, draft: "" } : input);
  }

  async function deleteChat(id: string) {
    const deleted = await runSessionAction(id, "delete", () => onDeleteSideSession(id));
    if (deleted) {
      setSessionInputs(inputs => {
        const remaining = new Map(inputs);
        remaining.delete(id);
        return remaining;
      });
    }
  }

  function navigateTabs(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const current = tabs.indexOf(event.target);
    if (current < 0) return;

    const nextIndex = {
      ArrowLeft: (current + tabs.length - 1) % tabs.length,
      ArrowRight: (current + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (nextIndex === undefined) return;
    const next = sideSessions[nextIndex];
    if (!next) return;

    event.preventDefault();
    onSelectSideSession(next.id);
    tabs[nextIndex]?.focus();
  }

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--surface)] text-[var(--foreground)]" aria-label="侧聊">
      <div className="flex shrink-0 items-center gap-0.5 border-b border-[var(--border)] px-2 py-1.5">
        <div role="tablist" aria-label="侧聊会话" onKeyDown={navigateTabs} className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-0.5 [scrollbar-width:none]">
          {sideSessions.map((session, index) => {
            const active = session.id === sessionId;
            const title = session.title || `侧聊 ${index + 1}`;
            return (
              <button
                key={session.id}
                ref={active ? activeTabRef : undefined}
                id={`${panelId}-tab-${session.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={active ? panelId : undefined}
                tabIndex={active || (!sessionId && index === 0) ? 0 : -1}
                title={title}
                onClick={() => onSelectSideSession(session.id)}
                className={cn(
                  "flex max-w-28 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]",
                  active ? "bg-[var(--sidebar-row-active)]" : "text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
                )}
              >
                <StatusDot status={(active ? sessionStatus : session.status) ?? session.status} className="size-1.5" />
                <span className="truncate">{title}</span>
              </button>
            );
          })}
        </div>
        <Button size="icon-xs" variant="ghost-muted" aria-label="新建侧聊" title="新建侧聊 (/btw)" disabled={creating} onClick={() => void createChat()}>
          {creating ? <LoaderCircle aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : <Plus aria-hidden="true" className="size-3.5" />}
        </Button>
        {sessionId && (
          <>
            <Button size="xs" variant="ghost-muted" disabled={pending.has("delete")} onClick={() => onPromoteToMain(sessionId)}>
              <ArrowUpRight aria-hidden="true" className="size-3.5" /> 转为主会话
            </Button>
            <Button size="icon-xs" variant="ghost-muted" aria-label="删除侧聊" title="删除侧聊" disabled={pending.size > 0} onClick={() => void deleteChat(sessionId)} className="hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-400">
              <Trash2 aria-hidden="true" className="size-3.5" />
            </Button>
          </>
        )}
      </div>

      {createError && <p role="alert" className="px-3 pt-2 text-[11px] wrap-break-word text-rose-700 dark:text-rose-400">{createError}</p>}
      <div
        id={panelId}
        role={sessionId ? "tabpanel" : undefined}
        aria-labelledby={sessionId ? `${panelId}-tab-${sessionId}` : undefined}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div
          ref={scrollRef}
          onScroll={event => {
            const element = event.currentTarget;
            stickToBottom.current = element.scrollHeight - element.clientHeight - element.scrollTop < 32;
          }}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div ref={messageListRef} className="flex min-h-full flex-col gap-3 px-3 py-3">
            {!sessionId ? (
              <p className="m-auto text-center text-[12px] text-[var(--muted-foreground)]">{sideSessions.length ? "选择一个侧聊" : "输入 /btw 或点击 + 开始侧聊"}</p>
            ) : !messages ? (
              <p role="status" className="m-auto text-center text-[12px] text-[var(--muted-foreground)]">正在加载侧聊…</p>
            ) : messages.length === 0 && !busy ? (
              <p className="m-auto text-center text-[12px] text-[var(--muted-foreground)]">发送第一条消息</p>
            ) : messages.map(message => message.role === "user" ? (
              <div key={message.id} className="ml-auto max-w-[90%] rounded-xl border border-[var(--border)] bg-[var(--message-surface)] px-2.5 py-1.5 text-[12px] wrap-break-word whitespace-pre-wrap">
                {message.content}
              </div>
            ) : (
              <div key={message.id} className="group flex min-w-0 flex-col gap-1 rounded-lg">
                <div className="flex min-h-6 flex-wrap items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                  <span className="font-medium">{message.role === "system" ? "系统" : "助手"}</span>
                  {message.status === "streaming" && (
                    <span role="status" className="flex items-center gap-1 text-[var(--accent)] dark:text-[#7db1ff]">
                      <LoaderCircle aria-hidden="true" className="size-3 motion-safe:animate-spin" /> 生成中…
                    </span>
                  )}
                  {message.status === "error" && <Badge tone="danger">异常</Badge>}
                  {message.status === "interrupted" && <Badge tone="neutral">已中断</Badge>}
                  {message.content && (
                    <div className="ml-auto pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 pointer-fine:group-focus-within:opacity-100">
                      <CopyButton text={message.content} />
                    </div>
                  )}
                </div>
                {(message.toolCalls.length > 0 || message.thinking || message.status === "streaming") && (
                  <ToolWorkLog
                    toolCalls={message.toolCalls}
                    thinking={message.thinking}
                    activity={message.status === "streaming" ? activeDetail?.activity : null}
                    startedAt={message.createdAt}
                    completedAt={message.status !== "streaming" ? message.updatedAt : undefined}
                    streaming={message.status === "streaming"}
                    compact
                  />
                )}
                {message.content && <div className="[&_.hoa-markdown]:text-[12px]"><MarkdownContent content={message.content} /></div>}
              </div>
            ))}
            {messages && (busy || activeDetail?.activity) && !streaming && (
              <LiveWorkingBar
                activity={activeDetail?.activity}
                fallbackLabel={sessionStatus === "waiting_approval" ? "等待审批确认…" : "正在启动侧聊…"}
              />
            )}
          </div>
        </div>

        {sessionId && (
          <form className="shrink-0 border-t border-[var(--border)] p-2.5" onSubmit={event => {
            event.preventDefault();
            void sendMessage();
          }}>
            {error && <p role="alert" className="mb-2 text-[11px] wrap-break-word text-rose-700 dark:text-rose-400">{error}</p>}
            <div className="composer-card flex items-end gap-1.5 rounded-xl p-1.5">
              <textarea
                aria-label="侧聊消息"
                rows={2}
                placeholder="继续提问…"
                value={draft}
                onChange={event => {
                  const value = event.currentTarget.value;
                  updateInput(sessionId, input => ({ ...input, draft: value }));
                }}
                onKeyDown={event => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
                  event.preventDefault();
                  void sendMessage();
                }}
                className="min-w-0 flex-1 resize-none bg-transparent px-1.5 pt-1 text-[12px] outline-none placeholder:text-[var(--muted-foreground)]"
              />
              {busy ? (
                <Button size="icon" variant="outline" aria-label="停止生成" title="停止生成" disabled={pending.has("cancel") || pending.has("delete")} onClick={() => void runSessionAction(sessionId, "cancel", () => onCancelSideSession(sessionId))}>
                  <Square aria-hidden="true" className="size-3 fill-current" />
                </Button>
              ) : (
                <Button type="submit" size="icon" variant="default" aria-label="发送消息" title="发送消息" disabled={!draft.trim() || pending.size > 0}>
                  {pending.has("send") ? <LoaderCircle aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : <ArrowUp aria-hidden="true" className="size-3.5" />}
                </Button>
              )}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
