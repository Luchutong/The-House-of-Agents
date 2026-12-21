import { ArrowUpRight, Check, ShieldAlert, X } from "lucide-react";
import { useState } from "react";
import type { ApprovalRequest } from "@hoa/contracts";
import { api } from "../api/client";
import { agentName, useWorkbench } from "../state";
import { Badge, Button } from "./ui/primitives";

export function ApprovalDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { data, select, refresh, report } = useWorkbench();
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!open) return null;

  const resolve = async (approval: ApprovalRequest, decision: "allow" | "deny" | "cancel") => {
    setBusyId(approval.id);
    try {
      await api.resolve(approval.id, { decision });
      await refresh();
    } catch (err) {
      report(err);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dialog-glass flex h-full w-full max-w-md flex-col border-y-0 border-r-0 rounded-none">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            <h2 className="text-[13.5px] font-semibold text-[var(--foreground)]">
              跨工作区待审批请求 ({data.pendingApprovals.length})
            </h2>
          </div>
          <Button variant="ghost-muted" size="icon-xs" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {data.pendingApprovals.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] py-12 text-center">
              <Check className="h-6 w-6 text-emerald-400/80" />
              <p className="mt-2 text-[12.5px] font-medium text-[var(--foreground)]">暂无待审批请求</p>
              <p className="mt-1 text-[11.5px] text-[var(--muted-foreground)]">
                任一工作区需要人工确认时都会在此集中提示
              </p>
            </div>
          ) : (
            data.pendingApprovals.map(item => (
              <div
                key={item.id}
                className="rounded-xl border border-amber-500/25 bg-[var(--surface)] p-3.5 shadow-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="warning">{item.workspaceName}</Badge>
                      <Badge tone="neutral">{item.sessionTitle}</Badge>
                      <Badge tone="neutral">{agentName(item.agentType)}</Badge>
                    </div>
                    <p className="pt-1 font-mono-code text-[12px] font-medium text-[var(--foreground)]">
                      {item.toolName}
                    </p>
                  </div>
                  <Button
                    variant="ghost-muted"
                    size="xs"
                    onClick={() => {
                      select({ workspaceId: item.workspaceId, sessionId: item.sessionId });
                      onClose();
                    }}
                    title="跳转到原会话"
                  >
                    <span>跳转</span>
                    <ArrowUpRight className="h-3 w-3" />
                  </Button>
                </div>

                <p className="mt-2 break-all rounded-lg border border-[var(--border)] bg-[var(--canvas)] px-2.5 py-2 font-mono-code text-[11.5px] text-[var(--foreground)]/90">
                  {item.summary}
                </p>

                <div className="mt-3 flex items-center justify-end gap-2">
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={busyId === item.id}
                    onClick={() => void resolve(item, "deny")}
                  >
                    拒绝
                  </Button>
                  <Button
                    variant="default"
                    size="xs"
                    disabled={busyId === item.id}
                    onClick={() => void resolve(item, "allow")}
                  >
                    允许执行
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
