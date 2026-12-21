import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { Plus, Quote, TerminalSquare, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { cn } from "../lib/cn";
import { useWorkbench } from "../state";
import { Button } from "./ui/primitives";

const activeTerminals = new Map<string, Terminal>();
const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

export function readTerminalExcerpt(terminalId: string, maxLines = 40): { text: string; fromSelection: boolean } {
  const term = activeTerminals.get(terminalId);
  const selected = term?.getSelection().trim();
  if (selected) return { text: selected, fromSelection: true };

  if (term) {
    const buf = term.buffer.active;
    const collected: string[] = [];
    for (let i = buf.length - 1; i >= 0 && collected.length < maxLines; i -= 1) {
      const line = buf.getLine(i)?.translateToString(true) ?? "";
      if (collected.length === 0 && !line.trim()) continue;
      collected.push(line);
    }
    const text = collected.reverse().join("\n").trim();
    if (text) return { text, fromSelection: false };
  }

  const raw = api.getTerminalTranscript(terminalId).replace(ANSI_ESCAPE_RE, "").replace(/\r/g, "");
  const lines = raw.split("\n").filter((line, idx, arr) => idx < arr.length - 1 || line.trim().length > 0);
  return { text: lines.slice(-maxLines).join("\n").trim(), fromSelection: false };
}

export function formatTerminalContextSnippet(title: string, cwd: string | undefined, excerpt: string): string {
  const header = cwd ? `${title} · ${cwd}` : title;
  return `\n\`\`\`terminal (${header})\n${excerpt}\n\`\`\`\n`;
}

export function TerminalViewport({ terminalId, theme }: { terminalId: string; theme: "dark" | "light" }) {
  const { appearance } = useWorkbench();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const isDark = theme === "dark";
    const term = new Terminal({
      cursorBlink: true,
      fontSize: appearance.fontSizeCode,
      lineHeight: 1.35,
      fontFamily:
        appearance.fontFamilyMono.trim() ||
        'ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace',
      theme: isDark
        ? {
            background: "#0a0a0a",
            foreground: "#f5f5f5",
            cursor: "#b4cbff",
            selectionBackground: "#343a47",
          }
        : {
            background: "#fafafa",
            foreground: "#18181b",
            cursor: "#26384e",
            selectionBackground: "#d0d6dd",
          },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;
    activeTerminals.set(terminalId, term);

    const syncSize = () => {
      try {
        fit.fit();
        if (term.cols > 0 && term.rows > 0) {
          api.send({ type: "terminal.resize", terminalId, cols: term.cols, rows: term.rows });
        }
      } catch {
        // ignore layout race
      }
    };

    const unsubscribe = api.subscribeTerminal(terminalId, chunk => {
      if (chunk) term.write(chunk);
    });
    const dataDisposable = term.onData(data => {
      api.send({ type: "terminal.input", terminalId, data });
    });
    const observer = new ResizeObserver(syncSize);
    observer.observe(host);
    requestAnimationFrame(syncSize);

    return () => {
      observer.disconnect();
      dataDisposable.dispose();
      unsubscribe();
      if (activeTerminals.get(terminalId) === term) activeTerminals.delete(terminalId);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [terminalId, theme]);

  // Live-update xterm typography when user adjusts Appearance settings
  useEffect(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) return;
    term.options.fontSize = appearance.fontSizeCode;
    term.options.fontFamily =
      appearance.fontFamilyMono.trim() ||
      'ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace';
    try {
      fit.fit();
      if (term.cols > 0 && term.rows > 0) {
        api.send({ type: "terminal.resize", terminalId, cols: term.cols, rows: term.rows });
      }
    } catch {
      // ignore layout race
    }
  }, [appearance.fontSizeCode, appearance.fontFamilyMono, terminalId]);

  return <div ref={hostRef} className="h-full w-full px-2 py-1.5" />;
}

export function TerminalPanel({
  onClose,
  theme,
}: {
  onClose: () => void;
  theme: "dark" | "light";
}) {
  const { data, workspace, insertIntoComposer, refresh, report } = useWorkbench();
  const [height, setHeight] = useState(250);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  const terminals = data.terminals.filter(t => workspace && t.workspaceId === workspace.id && t.alive);
  const currentId = terminals.some(t => t.id === activeTabId) ? activeTabId : terminals[0]?.id ?? null;

  const handleCreate = async () => {
    if (!workspace) return;
    try {
      const created = await api.createTerminal(workspace.id, {
        title: `终端 ${terminals.length + 1}`,
      });
      setActiveTabId(created.id);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const handleKill = async (terminalId: string) => {
    if (!workspace) return;
    try {
      await api.deleteTerminal(workspace.id, terminalId);
      await refresh();
    } catch (err) {
      report(err);
    }
  };

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = height;
    const onMove = (moveEvent: MouseEvent) => {
      const next = Math.max(150, Math.min(540, startHeight + (startY - moveEvent.clientY)));
      setHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const currentTerminal = terminals.find(t => t.id === currentId);

  const handleQuoteOutput = () => {
    if (!currentTerminal) return;
    const { text } = readTerminalExcerpt(currentTerminal.id, 40);
    if (!text) {
      report("当前终端暂无可引用的输出内容");
      return;
    }
    insertIntoComposer(formatTerminalContextSnippet(currentTerminal.title, currentTerminal.cwd, text));
  };

  return (
    <section
      style={{ height }}
      className="flex shrink-0 flex-col border-t border-[var(--border)] bg-[var(--terminal-bg)]"
    >
      {/* Top drag handle */}
      <div
        onMouseDown={startResize}
        className="h-1 w-full cursor-row-resize bg-transparent transition-colors hover:bg-[var(--accent)]/50"
      />

      {/* Tab strip */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--surface)]/70 px-2.5">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          <span className="mr-1.5 flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--muted-foreground)]">
            <TerminalSquare className="h-3.5 w-3.5" />
            <span>{workspace ? workspace.name : "终端"}</span>
          </span>
          {terminals.map(t => (
            <div
              key={t.id}
              onClick={() => setActiveTabId(t.id)}
              className={cn(
                "group flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] transition-colors cursor-pointer",
                currentId === t.id
                  ? "border-[var(--border-strong)] bg-[var(--canvas)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--muted-foreground)] hover:bg-[var(--sidebar-row-hover)] hover:text-[var(--foreground)]",
              )}
            >
              <span className="truncate">{t.title}</span>
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  void handleKill(t.id);
                }}
                className="rounded p-0.5 opacity-60 hover:bg-[var(--sidebar-row-active)] hover:opacity-100"
                aria-label="关闭终端"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
          {workspace && (
            <Button variant="ghost-muted" size="icon-xs" onClick={() => void handleCreate()} title="新建工作区终端">
              <Plus className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1">
          {currentTerminal && (
            <Button
              variant="ghost-muted"
              size="xs"
              onClick={handleQuoteOutput}
              title="引用终端选中内容（或最近 40 行输出）到对话输入框"
            >
              <Quote className="h-3 w-3" />
              <span>引用到对话</span>
            </Button>
          )}
          <Button variant="ghost-muted" size="icon-xs" onClick={onClose} title="隐藏终端面板">
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Viewport */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {!workspace ? (
          <div className="flex h-full items-center justify-center text-[12px] text-[var(--muted-foreground)]">
            请先选择一个工作区以打开独立终端
          </div>
        ) : !currentId ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-[12px] text-[var(--muted-foreground)]">
            <p className="font-mono-code text-[11.5px]">{workspace.rootPath}</p>
            <Button variant="secondary" size="sm" onClick={() => void handleCreate()}>
              <Plus className="h-3.5 w-3.5" />
              <span>在此工作区启动终端</span>
            </Button>
          </div>
        ) : (
          <TerminalViewport key={currentId} terminalId={currentId} theme={theme} />
        )}
      </div>
    </section>
  );
}
